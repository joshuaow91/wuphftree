import { execFileSync } from 'child_process'

// Give the app the PATH your shell has.
//
// macOS launches GUI apps from launchd, which never sources ~/.zprofile or ~/.zshrc —
// where Homebrew's shellenv puts /opt/homebrew/bin. A Dock-launched bundle therefore sees
// only /usr/bin:/bin:/usr/sbin:/sbin, and this app shells out to `git` (27 call sites),
// `gh` (9) and `claude` (8). Measured on this machine: gh, claude, node and npm all
// vanish under that PATH, and even `git` silently changes from the Homebrew build to the
// Xcode shim at /usr/bin/git — which can pop its own "install command line tools" dialog.
//
// Invisible under `npm run dev`, which inherits the terminal's environment. That is
// exactly why it has to be fixed BEFORE the first packaged build rather than after: from
// a terminal everything works, and from Finder almost nothing does.
//
// `-ilc` runs an interactive LOGIN shell so both .zprofile and .zshrc are read. It costs
// one shell startup (~100-300ms) once, at boot, before any window exists.
export function inheritLoginPath(): void {
  if (process.platform === 'win32') return
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    // `command -p printenv` avoids a user alias or function shadowing printenv.
    const out = execFileSync(shell, ['-ilc', 'command -p printenv PATH'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    // Only accept something that looks like a PATH, and only if it adds anything —
    // a profile that prints banners or errors must not be able to empty it.
    if (out.includes('/') && out.length > (process.env.PATH?.length ?? 0)) {
      process.env.PATH = out
    }
  } catch {
    // Keep whatever we had. A missing PATH entry surfaces as a clear "gh not found"
    // from the command that needed it, which is better than failing to start.
  }
}
