"""
Local development server for Rudra's portfolio.
Serves static files on http://127.0.0.1:8765 AND provides live /api/lastfm
and /api/pinterest endpoints (similar to Cloudflare Pages Functions) so
real-time song updates work locally.

Usage:
    python scripts/dev_server.py
"""
import http.server
import json
import os
import re
import socketserver
import sys
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from sync_feeds import (  # noqa: E402
    cache_drive_certificate_image,
    fetch_activities_data,
    fetch_github_data,
    fetch_hardcover_data,
    fetch_pinterest_data,
    fetch_spotify_data,
    fetch_trakt_data,
    load_local_env,
)

_MEM_CACHE = {}
_LOCKS_GUARD = threading.Lock()
_KEY_LOCKS = {}


def cached_fetch(key, ttl_seconds, fn):
    with _LOCKS_GUARD:
        lock = _KEY_LOCKS.setdefault(key, threading.Lock())
    with lock:
        now = time.time()
        entry = _MEM_CACHE.get(key)
        if entry and (now - entry[0]) < ttl_seconds:
            return entry[1]
        data = fn()
        if data:
            _MEM_CACHE[key] = (now, data)
        return data

load_local_env()

PORT = int(os.getenv('PORT', '8765'))
LASTFM_USER = os.getenv('LASTFM_USERNAME', 'rudrasarkar2006')
TRAKT_USER = os.getenv('TRAKT_USERNAME', 'rudrasarkar2006')
TRAKT_CLIENT_ID = os.getenv('TRAKT_CLIENT_ID', '').strip()
TMDB_API_KEY = os.getenv('TMDB_API_KEY', '').strip()
HARDCOVER_API_TOKEN = os.getenv('HARDCOVER_API_TOKEN', '').strip()
ACTIVITIES_SHEET_CSV_URL = os.getenv('ACTIVITIES_SHEET_CSV_URL', '').strip()
HEADERS = {'User-Agent': 'RudraPortfolioDev/1.0', 'Cache-Control': 'no-cache'}
PLACEHOLDER_HASHES = ('2a96cbd8b46e442fc41c2b86b821562f',)


def lookup_itunes_artwork(artist, track):
    query = f'{artist} {track}'.strip()
    if not query:
        return ''
    url = f'https://itunes.apple.com/search?term={urllib.parse.quote(query)}&media=music&limit=1'
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'RudraPortfolioDev/1.0'})
        with urllib.request.urlopen(req, timeout=2.5) as r:
            data = json.loads(r.read().decode('utf-8'))
        results = data.get('results') or []
        if results:
            art = results[0].get('artworkUrl100') or ''
            return art.replace('100x100bb', '300x300bb') if art else ''
    except Exception:
        return ''
    return ''


def fetch_live_lastfm():
    rss_url = f'https://lfm.xiffy.nl/{urllib.parse.quote(LASTFM_USER)}?t={int(time.time())}'
    req = urllib.request.Request(rss_url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=12) as r:
        xml_bytes = r.read()

    root = ET.fromstring(xml_bytes)
    channel = root.find('channel')
    ns = {'lfm': 'https://www.last.fm/api'}
    total_raw = channel.findtext('lfm:total', default='0', namespaces=ns) if channel is not None else '0'
    total_scrobbles = int(total_raw) if str(total_raw).isdigit() else 0

    tracks = []
    if channel is not None:
        for item in channel.findall('item')[:6]:
            pub_date = (item.findtext('pubDate') or '').strip()
            artist = (item.findtext('lfm:artist', default='', namespaces=ns) or '').strip()
            name = (item.findtext('lfm:track', default='', namespaces=ns) or '').strip()
            if not name:
                full_title = (item.findtext('title') or '').strip()
                if ' - ' in full_title:
                    artist, name = [p.strip() for p in full_title.split(' - ', 1)]
                else:
                    name = full_title
            album = (item.findtext('lfm:album', default='', namespaces=ns) or '').strip()
            url = (item.findtext('link') or '').strip()
            enc = item.find('enclosure')
            art = enc.attrib.get('url', '') if enc is not None else ''
            if not art or any(h in art for h in PLACEHOLDER_HASHES):
                art = lookup_itunes_artwork(artist, name)
            tracks.append({
                'name': name,
                'artist': artist,
                'album': album,
                'url': url,
                'image': art,
                'nowplaying': not bool(pub_date),
                'played_at': pub_date
            })

    return {
        'source': 'lastfm-rss-live',
        'configured': True,
        'username': LASTFM_USER,
        'profile_url': f'https://www.last.fm/user/{LASTFM_USER}',
        'synced_at': datetime.now(timezone.utc).isoformat(),
        'stats': {'playcount': total_scrobbles},
        'tracks': tracks,
        'top_artists': []
    }


class PortfolioHandler(http.server.SimpleHTTPRequestHandler):
    @staticmethod
    def _is_blocked_static_path(raw_path):
        decoded = urllib.parse.unquote(raw_path or '').replace('\\', '/')
        parts = [p for p in decoded.split('/') if p and p != '.']
        if not parts:
            return False
        if any(p.startswith('.') or p in ('..', '__pycache__') for p in parts):
            return True
        if parts[0] in ('scripts', 'functions') or decoded.lower().endswith(('.py', '.pyc', '.md')):
            return True
        return False

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/api/lastfm':
            try:
                payload = fetch_live_lastfm()
                self.send_json(200, payload)
            except Exception as exc:
                self.send_json(502, {'source': 'lastfm', 'configured': False, 'error': str(exc), 'tracks': []})
            return

        if parsed.path == '/api/trakt':
            if not TRAKT_CLIENT_ID:
                self.send_json(
                    501,
                    {
                        'source': 'trakt',
                        'configured': False,
                        'username': TRAKT_USER,
                        'movies': [],
                        'shows': [],
                        'history': [],
                    },
                )
                return
            try:
                payload = cached_fetch('trakt', 180, lambda: fetch_trakt_data(TRAKT_CLIENT_ID, TRAKT_USER, TMDB_API_KEY))
                self.send_json(200, payload)
            except Exception as exc:
                self.send_json(
                    502,
                    {'source': 'trakt', 'configured': True, 'error': str(exc), 'movies': [], 'shows': [], 'history': []},
                )
            return

        if parsed.path == '/api/books':
            if not HARDCOVER_API_TOKEN:
                self.send_json(
                    501,
                    {
                        'source': 'hardcover',
                        'configured': False,
                        'profile_url': 'https://hardcover.app/@rudrasarkar2006',
                        'books': [],
                    },
                )
                return
            try:
                payload = cached_fetch('books', 60, lambda: fetch_hardcover_data(HARDCOVER_API_TOKEN))
                self.send_json(200, payload)
            except Exception as exc:
                self.send_json(
                    502,
                    {'source': 'hardcover', 'configured': True, 'error': str(exc), 'books': []},
                )
            return

        if parsed.path == '/api/cert-image':
            qs = urllib.parse.parse_qs(parsed.query)
            file_id = (qs.get('id') or [''])[0].strip()
            if not re.fullmatch(r'[A-Za-z0-9_-]{10,}', file_id):
                self.send_json(400, {'error': 'Invalid file id'})
                return
            cached = cache_drive_certificate_image(file_id)
            if not cached or not os.path.exists(cached):
                self.send_json(502, {'error': 'Certificate image unavailable'})
                return
            ext = os.path.splitext(cached)[1].lower()
            ctype = {
                '.png': 'image/png',
                '.jpg': 'image/jpeg',
                '.jpeg': 'image/jpeg',
                '.webp': 'image/webp',
                '.gif': 'image/gif',
            }.get(ext, 'application/octet-stream')
            with open(cached, 'rb') as f:
                raw = f.read()
            self.send_response(200)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            self.wfile.write(raw)
            return

        if parsed.path == '/api/activities':
            if not ACTIVITIES_SHEET_CSV_URL:
                self.send_json(
                    501,
                    {'source': 'google-sheet-csv', 'configured': False, 'items': []},
                )
                return
            try:
                payload = cached_fetch('activities', 60, lambda: fetch_activities_data(ACTIVITIES_SHEET_CSV_URL))
                self.send_json(200, payload)
            except Exception as exc:
                self.send_json(
                    502,
                    {'source': 'google-sheet-csv', 'configured': True, 'error': str(exc), 'items': []},
                )
            return

        if parsed.path == '/api/github':
            try:
                payload = cached_fetch('github', 300, fetch_github_data)
                self.send_json(200, payload)
            except Exception as exc:
                self.send_json(502, {'source': 'github', 'configured': False, 'error': str(exc)})
            return

        if parsed.path == '/api/pinterest':
            try:
                payload = cached_fetch('pinterest', 300, fetch_pinterest_data)
                self.send_json(200, payload)
            except Exception as exc:
                self.send_json(502, {'source': 'pinterest', 'configured': False, 'error': str(exc), 'pins': []})
            return

        if parsed.path == '/api/spotify':
            try:
                payload = cached_fetch('spotify', 600, fetch_spotify_data)
                if not payload:
                    self.send_json(502, {'source': 'spotify', 'configured': False, 'embeds': []})
                    return
                self.send_json(200, payload)
            except Exception as exc:
                self.send_json(502, {'source': 'spotify', 'configured': False, 'error': str(exc), 'embeds': []})
            return

        if self._is_blocked_static_path(parsed.path):
            self.send_error(404, 'Not found')
            return

        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != '/api/contact':
            self.send_json(404, {'ok': False, 'error': 'Not found'})
            return

        try:
            length = int(self.headers.get('Content-Length') or '0')
            raw_body = self.rfile.read(min(length, 65536)).decode('utf-8', 'ignore')
            body = json.loads(raw_body) if raw_body else {}
        except Exception:
            self.send_json(400, {'ok': False, 'error': 'Invalid request payload.'})
            return

        if str(body.get('_website') or '').strip():
            self.send_json(200, {'ok': True, 'message': 'Note sent — saved directly to Google Form.'})
            return

        name = str(body.get('name') or body.get('entry.756757734') or '').strip()
        email = str(body.get('email') or body.get('entry.1370138129') or '').strip()
        message = str(body.get('message') or body.get('entry.1899293221') or '').strip()

        if not name:
            self.send_json(400, {'ok': False, 'error': 'Please enter your name.'})
            return
        if email and not re.match(r'^[^\s@]+@[^\s@]+\.[^\s@]+$', email):
            self.send_json(400, {'ok': False, 'error': 'Please enter a valid email address.'})
            return

        form_id = os.getenv('GOOGLE_FORM_ID', '1FAIpQLSd_UyexCzelQ8c1owPWMrTKJs34fq854HqtY7-i7-NadmJ0QQ').strip()
        view_url = f'https://docs.google.com/forms/d/e/{form_id}/viewform'
        post_url = f'https://docs.google.com/forms/d/e/{form_id}/formResponse'

        params = {
            'entry.756757734': name,
            'entry.1370138129': email,
            'entry.1899293221': message,
            'fvv': '1',
            'pageHistory': '0',
        }
        try:
            req_view = urllib.request.Request(view_url, headers=HEADERS)
            with urllib.request.urlopen(req_view, timeout=6) as resp_view:
                vhtml = resp_view.read().decode('utf-8', 'ignore')
            m_fbzx = re.search(r'name=["\']fbzx["\'][^>]+value=["\']([^"\']*)["\']', vhtml, re.I)
            if m_fbzx and m_fbzx.group(1):
                params['fbzx'] = m_fbzx.group(1)
        except Exception:
            pass

        try:
            encoded = urllib.parse.urlencode(params).encode('utf-8')
            req_post = urllib.request.Request(
                post_url,
                data=encoded,
                headers={
                    **HEADERS,
                    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                },
                method='POST',
            )
            with urllib.request.urlopen(req_post, timeout=8) as resp_post:
                resp_text = resp_post.read().decode('utf-8', 'ignore')
                final_url = resp_post.geturl() or ''
                confirmed = (
                    200 <= resp_post.status < 400
                    and 'accounts.google.com' not in final_url.lower()
                    and bool(
                        re.search(
                            r'freebirdFormviewerViewResponseConfirmationMessage|Your response has been recorded',
                            resp_text,
                            re.I,
                        )
                    )
                )
                if confirmed:
                    self.send_json(200, {'ok': True, 'message': 'Note sent — delivery confirmed by Google Form.'})
                    return
                self.send_json(
                    502,
                    {
                        'ok': False,
                        'error': 'Google Form did not confirm delivery (it may require Google sign-in). Please use Open Form above or email rudrasarkar2006@outlook.com.',
                    },
                )
                return
            self.send_json(502, {'ok': False, 'error': 'Unable to submit right now.'})
        except Exception:
            self.send_json(
                502,
                {
                    'ok': False,
                    'error': 'Unable to submit right now. Please try Open Form above or email rudrasarkar2006@outlook.com.',
                },
            )

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def send_json(self, status, data):
        raw = json.dumps(data, ensure_ascii=False).encode('utf-8')
        try:
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True


if __name__ == '__main__':
    print(f'Serving Rudra portfolio with live /api/lastfm, /api/trakt, /api/books, /api/activities at http://127.0.0.1:{PORT}/')
    with ReusableTCPServer(('127.0.0.1', PORT), PortfolioHandler) as httpd:
        httpd.serve_forever()
