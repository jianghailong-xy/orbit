package main

import "golang.org/x/sys/windows"

// protectOwnerOnlyDir gives dir an access list that lets this user, and no one else, in: one entry for the
// runner's user, inherited by everything made in it, and none inherited from above. It stands in for the
// 0600/0700 modes the Unix runner gives a session's socket and token, which Windows ignores: a Unix socket's
// file takes the access list of the directory it is made in, and connecting to it needs write access to that
// file, so a socket made in dir afterwards accepts this user's connections only.
func protectOwnerOnlyDir(dir string) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	acl, err := windows.ACLFromEntries([]windows.EXPLICIT_ACCESS{{
		AccessPermissions: windows.GENERIC_ALL,
		AccessMode:        windows.GRANT_ACCESS,
		Inheritance:       windows.SUB_CONTAINERS_AND_OBJECTS_INHERIT,
		Trustee: windows.TRUSTEE{
			TrusteeForm:  windows.TRUSTEE_IS_SID,
			TrusteeType:  windows.TRUSTEE_IS_USER,
			TrusteeValue: windows.TrusteeValueFromSID(user.User.Sid),
		},
	}}, nil)
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
}
