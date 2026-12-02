//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Owner-only storage on Windows. A mode of 0600 or 0700 means nothing to NTFS, so what keeps the runner token,
// config.json, secret files and the terminal credential from another account is the object's DACL: a protected
// one (nothing inherited from the parent) that allows this account, SYSTEM and the Administrators group, and no one
// else. SYSTEM and Administrators are there because Windows gives them the files of every account anyway (backup,
// take ownership); the profile directory itself is set up the same way. A directory's entries are inheritable, so
// whatever the runner creates below ORBIT_HOME is owner-only from its first byte.

// modeBitsMeanAccess is false: Go reports 0666 or 0777 for every file here, whoever may open it; the DACL says who
// may (privateACLProblem).
const modeBitsMeanAccess = false

// privateACLSIDs are this account's, SYSTEM's and the Administrators group's SIDs, read once.
var privateACLSIDs = sync.OnceValues(func() ([]*windows.SID, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, fmt.Errorf("read this account's SID: %w", err)
	}
	self, err := user.User.Sid.Copy()
	if err != nil {
		return nil, err
	}
	system, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		return nil, err
	}
	admins, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return nil, err
	}
	return []*windows.SID{self, system, admins}, nil
})

// privateSecurityDescriptor is the owner-only descriptor for a file, or for a directory whose entries its children
// inherit.
func privateSecurityDescriptor(dir bool) (*windows.SECURITY_DESCRIPTOR, error) {
	sids, err := privateACLSIDs()
	if err != nil {
		return nil, err
	}
	inherit := ""
	if dir {
		inherit = "OICI"
	}
	sddl := "D:P"
	for _, sid := range sids {
		sddl += fmt.Sprintf("(A;%s;FA;;;%s)", inherit, sid.String())
	}
	return windows.SecurityDescriptorFromString(sddl)
}

// privateSecurityAttributes is what CreateFile or CreateDirectory is handed so the object is owner-only as it is
// created, not a moment later.
func privateSecurityAttributes(dir bool) (*windows.SecurityAttributes, error) {
	sd, err := privateSecurityDescriptor(dir)
	if err != nil {
		return nil, err
	}
	return &windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}, nil
}

// restrictToOwner gives path the owner-only DACL. A path no other account can reach already is left alone, or, with
// protect, one whose owner-only DACL is also protected from what its parent hands down: setting a directory's DACL
// makes Windows walk every child to recompute what it inherits, which on ORBIT_HOME is every run's scratch directory.
func restrictToOwner(path string, protect bool) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if protect {
		if protected, err := privateACLProtected(path); err == nil && protected {
			return nil
		}
	} else if privateACLProblem(path) == nil {
		return nil
	}
	sd, err := privateSecurityDescriptor(info.IsDir())
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil); err != nil {
		return fmt.Errorf("restrict %s to this account: %w", path, err)
	}
	return nil
}

// privateACLProtected says whether path's DACL is protected and allows no one but this account, SYSTEM and
// Administrators.
func privateACLProtected(path string) (bool, error) {
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return false, err
	}
	control, _, err := sd.Control()
	if err != nil {
		return false, err
	}
	if control&windows.SE_DACL_PROTECTED == 0 {
		return false, nil
	}
	return privateACLProblemOf(path, sd) == nil, nil
}

// privateACLProblem says why another account could reach path, or nil when only this account, SYSTEM and
// Administrators can. It reads the DACL and owner and changes nothing.
func privateACLProblem(path string) error {
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("read the access list of %s: %w", path, err)
	}
	return privateACLProblemOf(path, sd)
}

// systemAuditACEType is SYSTEM_AUDIT_ACE_TYPE: an audit entry grants nothing.
const systemAuditACEType = 2

// creatorOwnerSID is CREATOR OWNER, an inherit-only placeholder for whoever creates a child: in an owner-only
// directory that can only be one of the accounts already allowed.
var creatorOwnerSID = sync.OnceValue(func() *windows.SID {
	sid, _ := windows.CreateWellKnownSid(windows.WinCreatorOwnerSid)
	return sid
})

func privateACLProblemOf(path string, sd *windows.SECURITY_DESCRIPTOR) error {
	sids, err := privateACLSIDs()
	if err != nil {
		return err
	}
	allowed := func(sid *windows.SID) bool {
		for _, ok := range sids {
			if sid.Equals(ok) {
				return true
			}
		}
		return false
	}
	// The owner may always rewrite the DACL, whatever it says.
	if owner, _, err := sd.Owner(); err == nil && owner != nil && !allowed(owner) {
		return fmt.Errorf("%s is owned by %s, not this account", path, sidName(owner))
	}
	dacl, _, err := sd.DACL()
	if errors.Is(err, windows.ERROR_OBJECT_NOT_FOUND) || (err == nil && dacl == nil) {
		return fmt.Errorf("%s has no access list: every account may open it", path)
	}
	if err != nil {
		return fmt.Errorf("read the access list of %s: %w", path, err)
	}
	for i := uint32(0); i < uint32(dacl.AceCount); i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, i, &ace); err != nil {
			return fmt.Errorf("read the access list of %s: %w", path, err)
		}
		switch ace.Header.AceType {
		case windows.ACCESS_DENIED_ACE_TYPE, systemAuditACEType:
			continue
		case windows.ACCESS_ALLOWED_ACE_TYPE:
			sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
			if allowed(sid) || (ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 && sid.Equals(creatorOwnerSID())) {
				continue
			}
			return fmt.Errorf("%s allows %s, not only this account", path, sidName(sid))
		default:
			return fmt.Errorf("%s has an access entry of type %d this runner does not read", path, ace.Header.AceType)
		}
	}
	return nil
}

// sidName is DOMAIN\name for sid, or its S-1-… string when it has no name here.
func sidName(sid *windows.SID) string {
	if account, domain, _, err := sid.LookupAccount(""); err == nil {
		if domain != "" {
			return domain + `\` + account
		}
		return account
	}
	return sid.String()
}

// chmodPrivate sets path's mode and, when the mode gives no one but the owner anything, the owner-only DACL: the
// mode alone only sets or clears the read-only attribute here.
func chmodPrivate(path string, perm os.FileMode) error {
	if err := os.Chmod(path, perm); err != nil {
		return err
	}
	if perm&0o077 != 0 {
		return nil
	}
	return restrictToOwner(path, false)
}

// fchmodPrivate is chmodPrivate for an open file. The handle os.OpenFile gives has no WRITE_DAC, so the DACL is set
// through the file's name; the caller opened it inside a directory that is already owner-only.
func fchmodPrivate(f *os.File, perm os.FileMode) error {
	if err := f.Chmod(perm); err != nil {
		return err
	}
	if perm&0o077 != 0 {
		return nil
	}
	return restrictToOwner(f.Name(), false)
}

// protectPrivateRoot makes path's owner-only DACL its own, no longer inherited from the parent, so a change above
// ORBIT_HOME cannot open it to another account.
func protectPrivateRoot(path string) error { return restrictToOwner(path, true) }
