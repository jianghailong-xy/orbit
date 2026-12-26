# The macos26-dev guest image

The macOS sandboxes' one profile ([plan](../../../docs/macos-sandbox-plan.md) §7): macOS 26 with Xcode, the Command Line Tools, Homebrew, Go,
Node and Python, and `orbit-mac-agent` in the session of its only user, `orbit`. It is a Tart image. Each Mac's
[channel](../mac-channel/README.md) fetches it by digest and saves its own clean state from it.

| File | What it is |
| --- | --- |
| `image.lock` | Every input, pinned: the base by digest, Tart, Packer, its Tart plugin and the toolchain by URL and SHA-256, Xcode by the hash of its code signature, and the versions the finished guest must report. |
| `macos26-dev.pkr.hcl` | Packer: a clone of the base, booted as the base's user `admin`, with `guest-setup.sh` run in it as root. |
| `guest-setup.sh` | The toolchain, Xcode with its licence and first launch done, the user `orbit` and its automatic login, the agent, software update and Spotlight off. |
| `guest-finish.sh` | Once, as root, at orbit's first login: Remote Login and Screen Sharing off, `admin` deleted. |
| `guest-session.sh` | At every boot, as root: screen lock, screen saver and sleep off. |
| `guest-check.sh` | The proof, run as `orbit` in the finished guest. |
| `bake.sh` | All of it on the Mac: `build`, `check`, `push`, `verify`. |

## Publishing

On an Apple silicon Mac with macOS 26 or later and `image.lock`'s Xcode in `/Applications` (or named by `ORBIT_MACOS_BAKE_XCODE`), as an ordinary user. No VM may be running there, since macOS allows two. The base takes about
29 GiB of disk once and a build up to 13 more, 3 of them only while it runs; `bake.sh` stops itself below 17 GiB free.

**A pulled image is on a Mac twice.** Tart keeps each pull in `<Tart home>/cache/OCIs/<registry>/…/sha256:…`, and the VM made from it is a clone that
shares its blocks. So the second copy costs almost nothing, but deleting only the VM frees almost nothing either: on the lab Mac 1.9 GiB, and another
7.2 GiB once the cached copy was gone too. To make room for the next image, delete both.

```bash
# On any machine with Go, from a clean commit:
(cd src/vm-init && CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath \
  -ldflags "-X main.version=$(git rev-parse --short=10 HEAD)" -o /tmp/orbit-mac-agent ./cmd/orbit-mac-agent)
git archive HEAD deploy/managed-runner/macos-sandbox-image src/vm-init/cmd/orbit-mac-agent | ssh MAC 'mkdir -p recipe && tar -x -C recipe'
scp /tmp/orbit-mac-agent MAC:

# On the Mac:
b=recipe/deploy/managed-runner/macos-sandbox-image/bake.sh
$b build macos26-dev ~/orbit-mac-agent
$b push macos26-dev 10.66.0.3:30500/orbit/macos26-dev:COMMIT     # prints …@sha256:…
$b verify macos26-dev 10.66.0.3:30500/orbit/macos26-dev@sha256:…
```

The digest goes into the channel's `profiles.macos26-dev.digest` and the apiserver's `sandbox.macos` profile.

**The registry's space.** An image is about 26 GiB there, and the registry's volume is shared with every deploy. Look at its free space before a
push. Its prune keeps the three newest tags of a repository, so delete an old tag by hand once no Mac names its digest.

## What is in it, and what is not

- **The base is pulled, not rebuilt.** Plan §7 wanted it rebuilt from Apple's restore image. That needs a full macOS disk beside the
  toolchain's, which the lab Mac has no room for, so `image.lock` pins Cirrus's published base by digest.
- **Xcode is the Mac's own copy.** OrbitKit's tests are XCTest, which the Command Line Tools do not have. Apple gives Xcode to signed-in developers
  only, so there is no URL to pin: `image.lock` pins the hash of its code signature, which covers every file of the app, and the guest checks its
  copy against it. The build only reads the Mac's app. No simulator runtime is in the image, so nothing here runs iOS tests. Apple's licence for
  Xcode is one more reason why the image stays in the private registry.
- **`orbit` is not an administrator.** Its only `sudo` is `orbit-mac-agent __set-clock`, which `set-time` uses. Homebrew works without it,
  because `orbit` owns `/opt/homebrew`; an installer package that needs root does not. Its password is random, and
  only `/etc/kcpassword`, which root alone reads, keeps it for the automatic login.
- **No way in but Tart's guest agent.** Remote Login and Screen Sharing are off and `admin` is gone.
- **System Integrity Protection is off,** as in Cirrus's base, whose Screen Recording grant for Tart's guest agent was written into `TCC.db`. The
  agent takes screenshots as a child of that program, so `orbit-mac-agent` has no grant of its own. Turning SIP on again takes a person in
  Recovery. The guest is a throwaway VM and `orbit` is not root, so it stays off.
- **The screen never dims or locks,** and the machine never sleeps: a clean state is restored days later with its clock moved on. macOS files
  those settings under the machine's UUID, and a bake gives its VM a new one, so the guest sets them again at each boot, within seconds of the login.
- **macOS does not ask about the local network.** It would ask on the screen, for `orbit-mac-agent`, in every sandbox: the network check of each create
  tries the gateway's network, 192.168.64.0/24, and 169.254.169.254, which macOS counts as local too. `guest-setup.sh` allows both ranges with Apple's
  own setting ([TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)), for every program in the
  guest. That opens nothing: `orbit-mac-netfilter` on the Mac is what blocks them. Its log names each refusal but
  169.254.169.254's: the guest looks for that one on its own link, where the filter answers for the gateway alone.
- **Homebrew does not update itself.** `/opt/homebrew/etc/homebrew/brew.env` says so. Its version is the base's.

## Changing a pin

Change the line in `image.lock` and the `fact` that names its version, then build and publish. For a new Xcode, install it on the Mac and take its version, `codesign -dvvv /Applications/Xcode.app` (`CDHash`) and `xcodebuild -version`; its `LSMinimumSystemVersion` must not be
above the guest's macOS. For a new base, take the digest of
`ghcr.io/cirruslabs/macos-tahoe-base:latest`, build, and let `guest-check.sh` name the facts that moved. The Packer plugin's version is also in
`macos26-dev.pkr.hcl`.
