# Security Policy

## Reporting Vulnerabilities

Please report security issues privately to the project maintainers before opening a public issue. If no private contact is configured for the repository yet, open a GitHub issue that asks for a private disclosure channel without including exploit details.

## Security Boundaries

Grimoire is local-first. Project content is stored on the user's Mac in local `.grimoire` project files. The Grimoire Vault lives inside the project bundle — it does not install to or depend on external directories.

API keys for optional cloud providers must be stored in macOS Keychain, not in SQLite, exported project files, logs, or screenshots.

Cloud provider support is BYOK only. Users choose a provider, provide their own key, and accept disclosure before Vault excerpts or Canvas context are sent off-device.

## Content Security Policy

`src-tauri/tauri.conf.json` sets `app.security.csp`. The packaged webview has no way to load or run remote code:

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self'; connect-src ipc: http://ipc.localhost;
object-src 'none'; base-uri 'self'; form-action 'none'
```

What each source is for:

- `default-src 'self'`, `script-src 'self'`: the JavaScript bundle inside the app. Tauri adds the nonce and hash for the scripts it injects itself. There is no `unsafe-eval`, no `unsafe-inline` for scripts, and no remote script host.
- `style-src 'self' 'unsafe-inline'`: the bundled stylesheet, plus the inline `style` attributes React writes for layout values such as progress width. Inline styles cannot be nonced.
- `img-src 'self' data:`: the app icon in the page head is a `data:` SVG. No other image source is allowed.
- `font-src 'self'`: the app uses system fonts and ships no font files. No font host is allowed.
- `connect-src ipc: http://ipc.localhost`: the Tauri IPC channel only. AI and update calls run in Rust, not in the webview, so no provider host appears here.
- `object-src 'none'`, `base-uri 'self'`, `form-action 'none'`: the app embeds no plugin content, has no `<base>` override and posts no forms.

Tauri adds the policy as a `<meta>` tag. `frame-ancestors` is not in the policy because a `<meta>` tag ignores it, and the app has no page that could embed it.

`app.security.devCsp` adds two things for `npm run tauri dev` only: `script-src 'unsafe-inline'` for the Vite React refresh preamble, and `ws://127.0.0.1:1420` with `http://127.0.0.1:1420` for the dev server and its hot-reload socket. The packaged app does not use this policy.

## Supported Versions

Until the first stable release, only the latest GitHub release receives security fixes.
