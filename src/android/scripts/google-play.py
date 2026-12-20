#!/usr/bin/env python3
"""Publish a release to Google Play through the Android Publisher API (v3), with the standard library and openssl.

    google-play.py publish --package ID --track internal|production --version-code N --version-name X
                           [--aab app-release.aab] [--notes-file release-notes/X.md]

The service account key is read from GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (its JSON text) and never written anywhere
but a private temporary file openssl signs with, deleted at once. The run is safe to repeat: a bundle Play already
holds is not uploaded again (a second tag on one commit, or a re-run), and a track that already rolls out this
versionCode is left as it is. A release on an app Play still calls a draft can only be a draft, so it is created as
one and the run says to roll it out in the Play Console.
"""
import argparse, base64, json, os, re, subprocess, sys, tempfile, time, urllib.error, urllib.parse, urllib.request

API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications'
UPLOAD = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications'
SCOPE = 'https://www.googleapis.com/auth/androidpublisher'
NOTES_LIMIT = 500  # Play's "What's new" per language


def fail(message):
    print(f'::error::{message}', file=sys.stderr)
    sys.exit(1)


class PlayError(Exception):
    pass


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def access_token(account):
    now = int(time.time())
    header = b64url(json.dumps({'alg': 'RS256', 'typ': 'JWT'}).encode())
    claims = b64url(json.dumps({'iss': account['client_email'], 'scope': SCOPE, 'aud': account['token_uri'],
                                'iat': now, 'exp': now + 3600}).encode())
    signing_input = f'{header}.{claims}'.encode()
    with tempfile.NamedTemporaryFile('w', suffix='.pem', dir=os.environ.get('RUNNER_TEMP')) as key:
        os.chmod(key.name, 0o600)
        key.write(account['private_key'])
        key.flush()
        signature = subprocess.run(['openssl', 'dgst', '-sha256', '-sign', key.name], input=signing_input,
                                   capture_output=True, check=True).stdout
    body = urllib.parse.urlencode({'grant_type': 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                                   'assertion': f'{signing_input.decode()}.{b64url(signature)}'}).encode()
    return request('POST', account['token_uri'], None, body, 'application/x-www-form-urlencoded')['access_token']


def request(method, url, token, body=None, content_type='application/json'):
    headers = {'Content-Type': content_type} if body is not None else {}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    try:
        with urllib.request.urlopen(urllib.request.Request(url, body, headers, method=method), timeout=600) as response:
            text = response.read()
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        detail = error.read().decode(errors='replace')
        try:
            detail = json.loads(detail)['error']['message']
        except (ValueError, KeyError, TypeError):
            pass
        raise PlayError(f'{method} {url.split("?")[0]} → HTTP {error.code}: {detail}') from None


def play_notes(path):
    """The Summary section as plain text, cut to Play's 500 characters at a word."""
    text = open(path, encoding='utf-8').read()
    summary = re.search(r'^## Summary\s*\n(.*?)(?=^## |\Z)', text, re.M | re.S)
    text = summary[1] if summary else text
    text = re.sub(r'\*\*|__|`', '', text)
    text = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', text)
    text = re.sub(r'\n{3,}', '\n\n', text).strip()
    if len(text) > NOTES_LIMIT:
        text = text[:NOTES_LIMIT - 1].rsplit(' ', 1)[0].rstrip(' ,;:') + '…'
    return text


def publish(args):
    raw = os.environ.get('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON', '')
    if not raw.strip():
        fail('Set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON in the google-play environment (see src/android/docs/release.md)')
    token = access_token(json.loads(raw))
    try:
        try:
            publish_edit(args, token, 'completed')
        except PlayError as error:
            if 'draft app' not in str(error).lower():
                raise
            # Play takes only draft releases until the app's first release is rolled out in the Play Console. The
            # failed edit was never committed, so the draft starts over in a new one, upload included.
            publish_edit(args, token, 'draft')
            print(f'::warning::Play still calls this app a draft: {args.version_name} is a draft release on the '
                  f'{args.track} track. Roll it out in the Play Console; later releases go out by themselves.')
    except PlayError as error:
        fail(str(error))


def publish_edit(args, token, status):
    app = f'{API}/{args.package}'
    code = args.version_code
    edit = request('POST', f'{app}/edits', token, b'{}')['id']
    held = {bundle['versionCode'] for bundle in request('GET', f'{app}/edits/{edit}/bundles', token).get('bundles', [])}
    if code in held:
        print(f'Play already holds versionCode {code}; not uploading it again')
    else:
        if not args.aab:
            fail(f'Play does not hold versionCode {code} and no bundle was built for it')
        with open(args.aab, 'rb') as aab:
            uploaded = request('POST', f'{UPLOAD}/{args.package}/edits/{edit}/bundles?uploadType=media', token,
                               aab.read(), 'application/octet-stream')
        if uploaded.get('versionCode') != code:
            fail(f'Play read versionCode {uploaded.get("versionCode")} from the bundle, expected {code}')
        print(f'Uploaded versionCode {code} (SHA-256 {uploaded.get("sha256")})')
    track = request('GET', f'{app}/edits/{edit}/tracks/{args.track}', token)
    for release in track.get('releases', []):
        if str(code) in release.get('versionCodes', []) and release.get('status') in ('completed', 'inProgress'):
            print(f'The {args.track} track already rolls out versionCode {code} ({release.get("name")})')
            request('DELETE', f'{app}/edits/{edit}', token)
            return
    release = {'name': args.version_name, 'versionCodes': [str(code)], 'status': status}
    if args.notes_file:
        release['releaseNotes'] = [{'language': 'en-US', 'text': play_notes(args.notes_file)}]
    request('PUT', f'{app}/edits/{edit}/tracks/{args.track}', token,
            json.dumps({'track': args.track, 'releases': [release]}).encode())
    request('POST', f'{app}/edits/{edit}:commit', token, b'')
    print(f'{args.version_name} (versionCode {code}) is on the {args.track} track as a {status} release')


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest='command', required=True)
    command = commands.add_parser('publish')
    command.add_argument('--package', required=True)
    command.add_argument('--track', required=True, choices=['internal', 'production'])
    command.add_argument('--version-code', required=True, type=int)
    command.add_argument('--version-name', required=True)
    command.add_argument('--aab')
    command.add_argument('--notes-file')
    command.set_defaults(run=publish)
    args = parser.parse_args()
    args.run(args)


if __name__ == '__main__':
    main()
