import csv
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

os.makedirs('data', exist_ok=True)
BASE_HEADERS = {'User-Agent': 'RudraPortfolioSync/1.0'}


def write_text_atomic(path, text):
    tmp_path = f'{path}.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(tmp_path, path)


def write_json_atomic(path, payload):
    write_text_atomic(path, json.dumps(payload, indent=2, ensure_ascii=False))


def load_local_env(path='.dev.vars'):
    if not os.path.exists(path):
        return
    try:
        with open(path, 'r', encoding='utf-8') as f:
            for line in f:
                stripped = line.strip()
                if not stripped or stripped.startswith('#') or '=' not in stripped:
                    continue
                k, v = stripped.split('=', 1)
                k, v = k.strip(), v.strip().strip('"').strip("'")
                if k and v:
                    os.environ.setdefault(k, v)
    except Exception:
        pass


load_local_env()

GITHUB_USER = os.getenv('GITHUB_USERNAME', 'rudrasarkar2006')
PINTEREST_USER = os.getenv('PINTEREST_USERNAME', 'rudrasarkar2006')
LASTFM_USER = os.getenv('LASTFM_USERNAME', 'rudrasarkar2006')
TRAKT_USER = os.getenv('TRAKT_USERNAME', 'rudrasarkar2006')
SPOTIFY_PROFILE_URL = os.getenv(
    'SPOTIFY_PROFILE_URL',
    'https://open.spotify.com/user/31ujigexrj3mhdubdz7xvi76d66e',
)

GITHUB_TOKEN = os.getenv('GITHUB_TOKEN', '').strip()
LASTFM_API_KEY = os.getenv('LASTFM_API_KEY', '').strip()
TRAKT_CLIENT_ID = os.getenv('TRAKT_CLIENT_ID', '').strip()
TMDB_API_KEY = os.getenv('TMDB_API_KEY', '').strip()
HARDCOVER_API_TOKEN = os.getenv('HARDCOVER_API_TOKEN', '').replace('Bearer ', '', 1).strip()
ACTIVITIES_SHEET_CSV_URL = os.getenv('ACTIVITIES_SHEET_CSV_URL', '').strip()


def fetch_json(url, extra_headers=None, timeout=20, retries=1):
    headers = dict(BASE_HEADERS)
    if extra_headers:
        headers.update(extra_headers)
    last_exc = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode('utf-8'))
        except Exception as exc:
            last_exc = exc
            if attempt < retries:
                time.sleep(0.5)
    raise last_exc


def fetch_pinned_repos(repos_list, headers):
    # 1. Preferred: Official GitHub GraphQL API when GITHUB_TOKEN is available
    if GITHUB_TOKEN:
        query = """
        query($login: String!) {
          user(login: $login) {
            pinnedItems(first: 6, types: REPOSITORY) {
              nodes {
                ... on Repository {
                  name
                  description
                  url
                  homepageUrl
                  stargazerCount
                  forkCount
                  pushedAt
                  primaryLanguage { name }
                  repositoryTopics(first: 5) {
                    nodes { topic { name } }
                  }
                }
              }
            }
          }
        }
        """
        payload = json.dumps({'query': query, 'variables': {'login': GITHUB_USER}}).encode('utf-8')
        gql_headers = dict(BASE_HEADERS)
        gql_headers.update({
            'Authorization': f'Bearer {GITHUB_TOKEN}',
            'Content-Type': 'application/json',
        })
        try:
            req = urllib.request.Request('https://api.github.com/graphql', data=payload, headers=gql_headers, method='POST')
            with urllib.request.urlopen(req, timeout=15) as r:
                res = json.loads(r.read().decode('utf-8'))
            nodes = res.get('data', {}).get('user', {}).get('pinnedItems', {}).get('nodes') or []
            if nodes:
                return [
                    {
                        'name': n.get('name'),
                        'html_url': n.get('url'),
                        'homepage': n.get('homepageUrl') or '',
                        'description': n.get('description') or '',
                        'language': (n.get('primaryLanguage') or {}).get('name') or '',
                        'topics': [t['topic']['name'] for t in (n.get('repositoryTopics') or {}).get('nodes', []) if t.get('topic')],
                        'stargazers_count': n.get('stargazerCount', 0),
                        'forks_count': n.get('forkCount', 0),
                        'pushed_at': n.get('pushedAt') or '',
                    }
                    for n in nodes
                ]
        except Exception as exc:
            print('GraphQL pinned query fallback:', exc)

    # 2. Fallback (no token): read pinned slugs from public GitHub profile and enrich via REST repos
    try:
        req = urllib.request.Request(f'https://github.com/{urllib.parse.quote(GITHUB_USER)}', headers=BASE_HEADERS)
        with urllib.request.urlopen(req, timeout=15) as r:
            html = r.read().decode('utf-8', errors='ignore')
        blocks = re.findall(r'<li[^>]*pinned-item-list-item[^>]*>(.*?)</li>', html, re.S)
        repo_map = {rp['name']: rp for rp in repos_list if rp.get('name')}
        pinned = []
        for blk in blocks[:6]:
            m_name = re.search(rf'href="/{re.escape(GITHUB_USER)}/([^"/]+)"', blk)
            if not m_name:
                continue
            name = m_name.group(1)
            if name in repo_map:
                pinned.append(repo_map[name])
            else:
                m_desc = re.search(r'<p[^>]*pinned-item-desc[^>]*>(.*?)</p>', blk, re.S)
                m_lang = re.search(r'itemprop="programmingLanguage"[^>]*>(.*?)<', blk)
                pinned.append({
                    'name': name,
                    'html_url': f'https://github.com/{GITHUB_USER}/{name}',
                    'homepage': '',
                    'description': re.sub(r'<[^>]+>', '', m_desc.group(1)).strip() if m_desc else '',
                    'language': m_lang.group(1).strip() if m_lang else '',
                    'topics': [],
                    'stargazers_count': 0,
                    'forks_count': 0,
                    'pushed_at': '',
                })
        return pinned
    except Exception as exc:
        print('Public pinned fallback error:', exc)
        return []


def fetch_github_data():
    headers = {}
    if GITHUB_TOKEN:
        headers['Authorization'] = f'Bearer {GITHUB_TOKEN}'

    profile = fetch_json(f'https://api.github.com/users/{GITHUB_USER}', headers)
    repos = fetch_json(f'https://api.github.com/users/{GITHUB_USER}/repos?sort=updated&per_page=100', headers)
    events = fetch_json(f'https://api.github.com/users/{GITHUB_USER}/events/public?per_page=15', headers)

    clean_repos = []
    for rp in repos:
        clean_repos.append({
            'name': rp.get('name'),
            'full_name': rp.get('full_name'),
            'html_url': rp.get('html_url'),
            'homepage': rp.get('homepage') or '',
            'description': rp.get('description') or '',
            'language': rp.get('language') or '',
            'topics': rp.get('topics') or [],
            'stargazers_count': rp.get('stargazers_count', 0),
            'forks_count': rp.get('forks_count', 0),
            'fork': bool(rp.get('fork', False)),
            'updated_at': rp.get('updated_at'),
            'pushed_at': rp.get('pushed_at')
        })

    clean_events = []
    for ev in events[:10]:
        repo_name = ev.get('repo', {}).get('name', '')
        ev_type = ev.get('type', '')
        payload = ev.get('payload', {})
        summary = ev_type.replace('Event', '')
        if ev_type == 'PushEvent':
            commits = payload.get('commits') or []
            count = payload.get('size', len(commits))
            msg = commits[0].get('message', '').splitlines()[0] if commits else ''
            summary = f"Pushed {count} commit(s)" + (f": {msg}" if msg else "")
        elif ev_type == 'CreateEvent':
            ref_type = payload.get('ref_type', 'repository')
            summary = f"Created {ref_type}"
        elif ev_type == 'WatchEvent':
            summary = "Starred repository"
        elif ev_type == 'ForkEvent':
            summary = "Forked repository"

        clean_events.append({
            'type': ev_type,
            'repo': repo_name,
            'repo_url': f'https://github.com/{repo_name}' if repo_name else '',
            'summary': summary,
            'created_at': ev.get('created_at')
        })

    pinned_repos = fetch_pinned_repos(clean_repos, headers)

    return {
        'source': 'github',
        'configured': True,
        'synced_at': datetime.now(timezone.utc).isoformat(),
        'profile': {
            'login': profile.get('login'),
            'name': profile.get('name') or 'Rudra Sarkar Surja',
            'bio': profile.get('bio') or '',
            'public_repos': profile.get('public_repos', len(clean_repos)),
            'followers': profile.get('followers', 0),
            'following': profile.get('following', 0),
            'html_url': profile.get('html_url')
        },
        'pinned': pinned_repos,
        'repos': clean_repos,
        'events': clean_events
    }


def sync_github():
    out = fetch_github_data()
    write_json_atomic('data/github.json', out)
    msg = f"{len(out['pinned'])} pinned, {len(out['repos'])} repos, {len(out['events'])} events"
    print(f"Synced GitHub: {msg}")
    return ('success', msg)


def fetch_pinterest_data():
    rss_url = f'https://www.pinterest.com/{urllib.parse.quote(PINTEREST_USER)}/feed.rss'
    xml_bytes = b''
    last_exc = None
    for idx, ua in enumerate((
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'RudraPortfolio/1.0 (+https://github.com/rudrasarkar2006)',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    )):
        if idx > 0:
            time.sleep(0.5 * idx)
        try:
            req = urllib.request.Request(
                rss_url,
                headers={
                    'User-Agent': ua,
                    'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
                    'Accept-Language': 'en-US,en;q=0.9',
                },
            )
            with urllib.request.urlopen(req, timeout=15) as r:
                candidate = r.read()
            if candidate and b'<item>' in candidate.lower():
                xml_bytes = candidate
                break
            last_exc = RuntimeError('Pinterest returned response without RSS items')
        except Exception as exc:
            last_exc = exc
    if not xml_bytes:
        raise last_exc or RuntimeError('Pinterest RSS unavailable')

    root = ET.fromstring(xml_bytes)
    channel = root.find('channel')
    pins = []
    if channel is not None:
        for item in channel.findall('item'):
            title = (item.findtext('title') or '').strip()
            link = (item.findtext('link') or '').strip()
            pub_date = (item.findtext('pubDate') or '').strip()
            desc = item.findtext('description') or ''
            m = re.search(r'src=["\']([^"\']+)["\']', desc)
            img = m.group(1) if m else ''
            img_hd = img.replace('/236x/', '/736x/') if '/236x/' in img else img
            if img_hd:
                pins.append({
                    'title': title,
                    'link': link,
                    'image': img_hd,
                    'thumbnail': img,
                    'pubDate': pub_date
                })

    if not pins:
        raise RuntimeError('Pinterest RSS returned 0 pins')

    return {
        'source': 'pinterest',
        'configured': True,
        'username': PINTEREST_USER,
        'profile_url': f'https://www.pinterest.com/{PINTEREST_USER}/',
        'synced_at': datetime.now(timezone.utc).isoformat(),
        'pins': pins
    }


def sync_pinterest():
    out = fetch_pinterest_data()
    write_json_atomic('data/pinterest.json', out)
    msg = f"{len(out['pins'])} pins"
    print(f"Synced Pinterest: {msg}")
    return ('success', msg)


def lookup_itunes_media(query, media='music'):
    query = (query or '').strip()
    if not query:
        return ''
    url = f'https://itunes.apple.com/search?term={urllib.parse.quote(query)}&media={media}&limit=1'
    try:
        req = urllib.request.Request(url, headers=BASE_HEADERS)
        with urllib.request.urlopen(req, timeout=3) as r:
            data = json.loads(r.read().decode('utf-8'))
        results = data.get('results') or []
        if results:
            art = results[0].get('artworkUrl100') or ''
            return art.replace('100x100bb', '300x300bb') if art else ''
    except Exception:
        return ''
    return ''


def lookup_itunes_artwork(artist, track):
    return lookup_itunes_media(f'{artist} {track}'.strip(), media='music')


def sync_lastfm_via_rss():
    rss_url = f'https://lfm.xiffy.nl/{urllib.parse.quote(LASTFM_USER)}'
    req = urllib.request.Request(rss_url, headers=BASE_HEADERS)
    with urllib.request.urlopen(req, timeout=15) as r:
        xml_bytes = r.read()

    root = ET.fromstring(xml_bytes)
    channel = root.find('channel')
    ns = {'lfm': 'https://www.last.fm/api'}
    total_raw = channel.findtext('lfm:total', default='0', namespaces=ns) if channel is not None else '0'
    total_scrobbles = int(total_raw) if str(total_raw).isdigit() else 0

    tracks = []
    if channel is not None:
        for item in channel.findall('item')[:8]:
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
            if not art or '2a96cbd8b46e442fc41c2b86b821562f' in art:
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

    out = {
        'source': 'lastfm-rss',
        'configured': True,
        'username': LASTFM_USER,
        'profile_url': f'https://www.last.fm/user/{LASTFM_USER}',
        'synced_at': datetime.now(timezone.utc).isoformat(),
        'stats': {
            'playcount': total_scrobbles
        },
        'tracks': tracks,
        'top_artists': []
    }
    write_json_atomic('data/lastfm.json', out)
    msg = f"{len(tracks)} tracks, {total_scrobbles} scrobbles (RSS)"
    print(f"Synced Last.fm (RSS fallback): {len(tracks)} tracks, {total_scrobbles} scrobbles")
    return msg


def sync_lastfm():
    if LASTFM_API_KEY:
        base = f'https://ws.audioscrobbler.com/2.0/?user={urllib.parse.quote(LASTFM_USER)}&api_key={urllib.parse.quote(LASTFM_API_KEY)}&format=json'
        try:
            recent_data = fetch_json(f'{base}&method=user.getrecenttracks&limit=6')
            user_data = fetch_json(f'{base}&method=user.getinfo')
            top_data = fetch_json(f'{base}&method=user.gettopartists&period=1month&limit=5')

            raw_tracks = recent_data.get('recenttracks', {}).get('track', [])
            if isinstance(raw_tracks, dict):
                raw_tracks = [raw_tracks]

            tracks = []
            for t in raw_tracks:
                images = t.get('image') or []
                art = ''
                for size in ('extralarge', 'large', 'medium'):
                    found = next((img.get('#text') for img in images if img.get('size') == size and img.get('#text')), '')
                    if found:
                        art = found
                        break
                tracks.append({
                    'name': t.get('name', ''),
                    'artist': (t.get('artist') or {}).get('#text', ''),
                    'album': (t.get('album') or {}).get('#text', ''),
                    'url': t.get('url', ''),
                    'image': art,
                    'nowplaying': bool((t.get('@attr') or {}).get('nowplaying') == 'true'),
                    'played_at': (t.get('date') or {}).get('#text', '')
                })

            top_artists = [
                {
                    'name': a.get('name', ''),
                    'playcount': int(a.get('playcount', 0)),
                    'url': a.get('url', '')
                }
                for a in (top_data.get('topartists', {}).get('artist') or [])[:5]
            ]

            user_info = user_data.get('user', {})
            out = {
                'source': 'lastfm',
                'configured': True,
                'username': LASTFM_USER,
                'profile_url': f'https://www.last.fm/user/{LASTFM_USER}',
                'synced_at': datetime.now(timezone.utc).isoformat(),
                'stats': {
                    'playcount': int(user_info.get('playcount', 0)) if user_info.get('playcount') else 0
                },
                'tracks': tracks,
                'top_artists': top_artists
            }
            write_json_atomic('data/lastfm.json', out)
            msg = f"{len(tracks)} tracks (API)"
            print(f"Synced Last.fm (API): {len(tracks)} tracks")
            return ('success', msg)
        except urllib.error.HTTPError as err:
            print(f"Last.fm official API unavailable (HTTP {err.code}), trying public RSS bridge...")
        except Exception as exc:
            print(f"Last.fm official API error ({exc}), trying public RSS bridge...")

    rss_msg = sync_lastfm_via_rss()
    return ('success', rss_msg)


def get_tmdb_poster(media_type, tmdb_id):
    if not TMDB_API_KEY or not tmdb_id:
        return ''
    kind = 'movie' if media_type == 'movie' else 'tv'
    try:
        data = fetch_json(
            f'https://api.themoviedb.org/3/{kind}/{tmdb_id}?api_key={urllib.parse.quote(TMDB_API_KEY)}'
        )
        path = data.get('poster_path')
        return f'https://image.tmdb.org/t/p/w342{path}' if path else ''
    except Exception:
        return ''


def normalize_trakt_poster(raw):
    if not raw or not isinstance(raw, str):
        return ''
    if raw.startswith('http://') or raw.startswith('https://'):
        return raw
    return f"https://{raw.lstrip('/')}"


def merge_trakt_collection(kind, watched, rated, username, headers, tmdb_key='', history_entries=None):
    merged = {}
    is_movie = kind == 'movie'
    url_section = 'movies' if is_movie else 'shows'

    def upsert(media_obj, watched_at='', rated_at='', rating=None, plays=0):
        if not media_obj:
            return
        ids = media_obj.get('ids') or {}
        slug = ids.get('slug') or ''
        key = ids.get('trakt') or slug or f"{media_obj.get('title', '')}-{media_obj.get('year', '')}"
        existing = merged.get(key) or {
            'type': kind,
            'title': media_obj.get('title', ''),
            'year': str(media_obj.get('year') or ''),
            'subtitle': str(media_obj.get('year') or ''),
            'rating': None,
            'rated_at': '',
            'watched_at': '',
            'activity_at': '',
            'plays': 0,
            '_slug': slug,
            '_tmdb_id': ids.get('tmdb'),
            'url': f"https://trakt.tv/{url_section}/{slug}" if slug else f"https://trakt.tv/users/{username}",
            'poster': '',
        }

        posters = ((media_obj.get('images') or {}).get('poster') or [])
        if posters and not existing['poster']:
            existing['poster'] = normalize_trakt_poster(posters[0])
        if watched_at and watched_at > existing['watched_at']:
            existing['watched_at'] = watched_at
        if rated_at and rated_at > existing['rated_at']:
            existing['rated_at'] = rated_at
        if isinstance(rating, int):
            existing['rating'] = rating
        if isinstance(plays, int) and plays > existing['plays']:
            existing['plays'] = plays
        existing['activity_at'] = max(existing['watched_at'], existing['rated_at'])
        merged[key] = existing

    for entry in (watched or []):
        upsert(
            entry.get(kind),
            watched_at=entry.get('last_watched_at') or '',
            plays=entry.get('plays') or 0,
        )

    for entry in (history_entries or []):
        upsert(
            entry.get(kind),
            watched_at=entry.get('watched_at') or '',
        )

    for entry in (rated or []):
        upsert(
            entry.get(kind),
            rated_at=entry.get('rated_at') or '',
            rating=entry.get('rating'),
        )

    existing_posters = {}
    if os.path.exists('data/trakt.json'):
        try:
            with open('data/trakt.json', 'r', encoding='utf-8') as f:
                snap = json.load(f) or {}
            for entry in (snap.get('movies') or []) + (snap.get('shows') or []):
                if entry.get('url') and entry.get('poster'):
                    existing_posters[entry['url']] = entry['poster']
        except Exception:
            pass

    items = list(merged.values())
    missing = []
    for item in items:
        if not item['poster'] and item.get('url') in existing_posters:
            item['poster'] = existing_posters[item['url']]
        if not item['poster']:
            missing.append(item)

    def _fill_poster(item):
        if item['_slug']:
            try:
                detail = fetch_json(
                    f"https://api.trakt.tv/{url_section}/{urllib.parse.quote(item['_slug'])}?extended=images",
                    headers,
                    timeout=12,
                    retries=0,
                )
                posters = ((detail.get('images') or {}).get('poster') or [])
                if posters:
                    item['poster'] = normalize_trakt_poster(posters[0])
            except Exception:
                pass
        if not item['poster'] and tmdb_key and item['_tmdb_id']:
            item['poster'] = get_tmdb_poster('movie' if is_movie else 'tv', item['_tmdb_id'])

    if missing:
        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(_fill_poster, missing))

    for item in items:
        item.pop('_slug', None)
        item.pop('_tmdb_id', None)

    items.sort(key=lambda x: x.get('activity_at') or '', reverse=True)
    return items


def fetch_trakt_data(client_id=TRAKT_CLIENT_ID, username=TRAKT_USER, tmdb_key=TMDB_API_KEY):
    headers = {
        'Content-Type': 'application/json',
        'trakt-api-version': '2',
        'trakt-api-key': client_id,
    }
    base = f'https://api.trakt.tv/users/{urllib.parse.quote(username)}'

    def _safe_fetch(endpoint, default=None):
        req_timeout = 6 if default is not None else 10
        req_retries = 0 if default is not None else 1
        try:
            return fetch_json(f'{base}/{endpoint}', headers, timeout=req_timeout, retries=req_retries)
        except Exception:
            if default is not None:
                return default
            raise

    endpoints = (
        ('watched_movies', 'watched/movies?extended=images', None),
        ('history_movies', 'history/movies?limit=50&extended=images', []),
        ('rated_movies', 'ratings/movies?extended=images', None),
        ('watched_shows', 'watched/shows', None),
        ('history_episodes', 'history/episodes?limit=50', []),
        ('rated_shows', 'ratings/shows?extended=images', None),
        ('stats', 'stats', {}),
    )
    fetched = {}
    with ThreadPoolExecutor(max_workers=7) as pool:
        future_map = {
            key: pool.submit(_safe_fetch, path, default)
            for key, path, default in endpoints
        }
        for key, fut in future_map.items():
            fetched[key] = fut.result()

    watched_movies = fetched['watched_movies']
    history_movies = fetched['history_movies']
    rated_movies = fetched['rated_movies']
    watched_shows = fetched['watched_shows']
    history_episodes = fetched['history_episodes']
    rated_shows = fetched['rated_shows']
    stats = fetched['stats']

    movies = merge_trakt_collection('movie', watched_movies, rated_movies, username, headers, tmdb_key, history_movies)
    shows = merge_trakt_collection('show', watched_shows, rated_shows, username, headers, tmdb_key, history_episodes)
    rated_scores = [i['rating'] for i in (movies + shows) if isinstance(i.get('rating'), int)]
    avg_rating = round(sum(rated_scores) / len(rated_scores), 1) if rated_scores else None

    history = sorted(movies + shows, key=lambda x: x.get('activity_at') or '', reverse=True)[:8]

    return {
        'source': 'trakt',
        'configured': True,
        'username': username,
        'profile_url': f'https://trakt.tv/users/{username}',
        'history_url': f'https://app.trakt.tv/profile/{username}/history?mode=movie',
        'synced_at': datetime.now(timezone.utc).isoformat(),
        'stats': {
            'movies_watched': max((stats.get('movies') or {}).get('watched', 0), len(movies)),
            'shows_watched': max((stats.get('shows') or {}).get('watched', 0), len(shows)),
            'rated_count': len(rated_scores),
            'avg_rating': avg_rating,
            'episodes_watched': (stats.get('episodes') or {}).get('watched', 0),
            'minutes': ((stats.get('movies') or {}).get('minutes', 0) + (stats.get('episodes') or {}).get('minutes', 0)),
        },
        'movies': movies,
        'shows': shows,
        'history': history,
    }


def sync_trakt():
    if not TRAKT_CLIENT_ID:
        print("Skipped Trakt sync (TRAKT_CLIENT_ID not set)")
        return ('skipped', 'TRAKT_CLIENT_ID not configured')

    out = fetch_trakt_data(TRAKT_CLIENT_ID, TRAKT_USER, TMDB_API_KEY)
    write_json_atomic('data/trakt.json', out)
    msg = f"{len(out['movies'])} movies, {len(out['shows'])} shows"
    print(f"Synced Trakt: {msg}")
    return ('success', msg)


def fetch_spotify_data():
    import html as html_lib

    existing_embeds = []
    if os.path.exists('data/spotify.json'):
        try:
            with open('data/spotify.json', 'r', encoding='utf-8') as f:
                existing_embeds = (json.load(f) or {}).get('embeds') or []
        except Exception:
            existing_embeds = []

    manual_embeds = [
        e for e in existing_embeds
        if isinstance(e, dict) and (e.get('pinned') or e.get('type') not in (None, 'playlist'))
    ]

    req = urllib.request.Request(SPOTIFY_PROFILE_URL, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=15) as r:
        profile_html = r.read().decode('utf-8', 'ignore')

    playlist_ids = list(dict.fromkeys(re.findall(r'href="/playlist/([A-Za-z0-9]+)"', profile_html)))
    if not playlist_ids:
        playlist_ids = list(dict.fromkeys(re.findall(r'open\.spotify\.com/playlist/([A-Za-z0-9]+)', profile_html)))

    if not playlist_ids:
        return None

    discovered = []
    for pid in playlist_ids[:6]:
        purl = f'https://open.spotify.com/playlist/{pid}'
        preq = urllib.request.Request(purl, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(preq, timeout=15) as pr:
            phtml = pr.read().decode('utf-8', 'ignore')

        title_match = re.search(r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']*)["\']', phtml)
        desc_match = re.search(r'<meta[^>]+property=["\']og:description["\'][^>]+content=["\']([^"\']*)["\']', phtml)
        raw_title = html_lib.unescape(title_match.group(1)).strip() if title_match else 'Playlist'
        raw_desc = html_lib.unescape(desc_match.group(1)).strip() if desc_match else ''
        count_match = re.search(r'(\d+)\s+items?', raw_desc, re.I)
        item_count = int(count_match.group(1)) if count_match else 0

        discovered.append({
            'id': pid,
            'type': 'playlist',
            'title': raw_title,
            'item_count': item_count,
            'subtitle': f'{item_count:,} items · Public playlist' if item_count else 'Public playlist',
            'url': purl,
            'height': 352,
        })

    title_counts = {}
    for item in discovered:
        t = item['title']
        title_counts[t] = title_counts.get(t, 0) + 1

    for item in discovered:
        t = item['title']
        if title_counts.get(t, 0) > 1:
            short_base = re.sub(r'^[^-]+-\s*last\.fm\s*-\s*', '', t, flags=re.I).strip() or t
            item['label'] = f"{short_base} ({item['item_count']:,})" if item['item_count'] else short_base
        else:
            item['label'] = t

    discovered.sort(key=lambda x: (1 if 'last.fm - top tracks' in x['title'].lower() else 0))

    for item in discovered:
        item.pop('item_count', None)

    seen_urls = {e.get('url') for e in discovered if isinstance(e, dict)}
    combined = discovered + [e for e in manual_embeds if e.get('url') not in seen_urls]

    return {
        'source': 'spotify',
        'configured': True,
        'profile_url': SPOTIFY_PROFILE_URL,
        'synced_at': datetime.now(timezone.utc).isoformat(),
        'embeds': combined,
    }


def sync_spotify():
    out = fetch_spotify_data()
    if not out or not out.get('embeds'):
        raise RuntimeError('Spotify profile lookup returned 0 public playlists')
    write_json_atomic('data/spotify.json', out)
    msg = f"{len(out['embeds'])} public embeds"
    print(f"Synced Spotify: {msg}")
    return ('success', msg)


HARDCOVER_STATUS = {
    1: ('want-to-read', 'Want to Read', 2),
    2: ('currently-reading', 'Reading', 0),
    3: ('read', 'Read', 1),
    4: ('paused', 'Paused', 3),
    5: ('did-not-finish', 'Did Not Finish', 4),
}

HARDCOVER_QUERY = """
query PortfolioBookshelf {
  me {
    id
    username
    name
    user_books(order_by: { updated_at: desc }, limit: 100) {
      id
      status_id
      rating
      date_added
      last_read_date
      updated_at
      edition {
        image {
          url
        }
      }
      book {
        id
        title
        slug
        release_year
        pages
        image {
          url
        }
        contributions {
          author {
            name
          }
        }
      }
    }
  }
}
"""


def fetch_hardcover_data(token=HARDCOVER_API_TOKEN):
    clean_token = (token or '').strip()
    if clean_token.lower().startswith('bearer '):
        clean_token = clean_token[7:].strip()

    payload = None
    last_exc = None
    for attempt in range(2):
        try:
            req = urllib.request.Request(
                'https://api.hardcover.app/v1/graphql',
                data=json.dumps({'query': HARDCOVER_QUERY}).encode('utf-8'),
                headers={
                    'Content-Type': 'application/json',
                    'Authorization': f'Bearer {clean_token}',
                    'User-Agent': 'RudraPortfolioSync/1.0',
                },
                method='POST',
            )
            with urllib.request.urlopen(req, timeout=22) as r:
                payload = json.loads(r.read().decode('utf-8'))
            break
        except Exception as exc:
            last_exc = exc
            if attempt == 0:
                time.sleep(0.6)
    if payload is None:
        raise last_exc

    me_list = ((payload.get('data') or {}).get('me')) or []
    if not me_list:
        errs = payload.get('errors') or []
        raise RuntimeError(errs[0].get('message') if errs else 'Empty Hardcover profile')

    me = me_list[0]
    username = me.get('username') or 'rudrasarkar2006'
    profile_url = f'https://hardcover.app/@{urllib.parse.quote(username)}'

    books = []
    for ub in me.get('user_books') or []:
        if ub.get('status_id') == 6:
            continue
        b = ub.get('book') or {}
        title = (b.get('title') or '').strip()
        if not title:
            continue

        shelf, shelf_label, order = HARDCOVER_STATUS.get(
            ub.get('status_id'), ('want-to-read', 'Want to Read', 5)
        )
        authors = []
        for c in b.get('contributions') or []:
            name = ((c.get('author') or {}).get('name') or '').strip()
            if name and name not in authors:
                authors.append(name)

        cover = (
            ((ub.get('edition') or {}).get('image') or {}).get('url')
            or (b.get('image') or {}).get('url')
            or ''
        )
        if not cover:
            first_author = authors[0] if authors else ''
            cover = lookup_itunes_media(f'{title} {first_author}'.strip(), media='ebook')

        rating = ub.get('rating')
        slug = b.get('slug') or ''
        books.append({
            'title': title,
            'author': ', '.join(authors),
            'shelf': shelf,
            'shelf_label': shelf_label,
            '_order': order,
            'rating': rating if isinstance(rating, (int, float)) and rating > 0 else None,
            'year': str(b.get('release_year')) if b.get('release_year') else '',
            'pages': b.get('pages'),
            'date_added': ub.get('date_added') or '',
            'date_read': ub.get('last_read_date') or '',
            'updated_at': ub.get('updated_at') or '',
            'cover': cover,
            'url': f'https://hardcover.app/books/{slug}' if slug else profile_url,
        })

    books.sort(key=lambda x: (x['_order'], -(datetime.fromisoformat(x['updated_at'].replace('Z', '+00:00')).timestamp() if x['updated_at'] else 0)))
    for item in books:
        item.pop('_order', None)

    stats = {
        'total': len(books),
        'reading': sum(1 for b in books if b['shelf'] == 'currently-reading'),
        'read': sum(1 for b in books if b['shelf'] == 'read'),
        'want_to_read': sum(1 for b in books if b['shelf'] == 'want-to-read'),
        'dnf': sum(1 for b in books if b['shelf'] in ('did-not-finish', 'paused')),
        'rated': sum(1 for b in books if isinstance(b.get('rating'), (int, float)) and b['rating'] > 0),
    }

    return {
        'source': 'hardcover',
        'configured': True,
        'username': username,
        'profile_url': profile_url,
        'synced_at': datetime.now(timezone.utc).isoformat(),
        'stats': stats,
        'books': books,
    }


def sync_books():
    if not HARDCOVER_API_TOKEN:
        print("Skipped Hardcover sync (HARDCOVER_API_TOKEN not set)")
        return ('skipped', 'HARDCOVER_API_TOKEN not configured')

    out = fetch_hardcover_data(HARDCOVER_API_TOKEN)
    write_json_atomic('data/books.json', out)
    msg = f"{len(out['books'])} books (@{out['username']})"
    print(f"Synced Hardcover: {msg}")
    return ('success', msg)


def _extract_drive_id(raw_url):
    if not raw_url:
        return ''
    m = re.search(r'[?&]id=([A-Za-z0-9_-]+)', raw_url) or re.search(r'/file/d/([A-Za-z0-9_-]+)', raw_url)
    return m.group(1) if m else ''


def _detect_image_ext(data):
    if not data or len(data) < 12:
        return ''
    if data[:8] == b'\x89PNG\r\n\x1a\n':
        return '.png'
    if data[:3] == b'\xff\xd8\xff':
        return '.jpg'
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return '.webp'
    if data[:3] == b'GIF':
        return '.gif'
    return ''


def cache_drive_certificate_image(file_id, out_dir='assets/certs'):
    if not file_id or not re.fullmatch(r'[A-Za-z0-9_-]{10,}', file_id):
        return ''
    os.makedirs(out_dir, exist_ok=True)
    for ext in ('.jpg', '.png', '.webp', '.gif'):
        existing = os.path.join(out_dir, f'{file_id}{ext}')
        if os.path.exists(existing) and os.path.getsize(existing) > 0:
            return f'{out_dir}/{file_id}{ext}'

    candidates = [
        f'https://drive.usercontent.google.com/download?id={urllib.parse.quote(file_id)}&export=view',
        f'https://drive.google.com/thumbnail?id={urllib.parse.quote(file_id)}&sz=w1600',
    ]
    for url in candidates:
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            with urllib.request.urlopen(req, timeout=12) as r:
                raw = r.read()
            ext = _detect_image_ext(raw)
            if not ext:
                continue
            dest = os.path.join(out_dir, f'{file_id}{ext}')
            with open(dest, 'wb') as f:
                f.write(raw)
            return f'{out_dir}/{file_id}{ext}'
        except Exception:
            continue
    return ''


def fetch_activities_data(csv_url=ACTIVITIES_SHEET_CSV_URL, download_certs=True):
    req = urllib.request.Request(csv_url, headers=BASE_HEADERS)
    with urllib.request.urlopen(req, timeout=15) as r:
        raw_csv = r.read().decode('utf-8-sig')

    items = []
    for raw_row in csv.DictReader(io.StringIO(raw_csv)):
        row = {(k or '').strip().lower(): (v or '').strip() for k, v in raw_row.items()}
        title = row.get('title', '')
        if not title:
            continue

        raw_cat = row.get('category', 'certification').lower()
        if 'achiev' in raw_cat:
            category = 'achievement'
        elif 'co' in raw_cat:
            category = 'co-curricular'
        else:
            category = 'certification'

        raw_file = row.get('certificate file') or row.get('image_url') or row.get('image url') or row.get('file') or ''
        image_url = raw_file
        remote_image_url = ''
        file_url = ''
        drive_id = _extract_drive_id(raw_file)
        if drive_id:
            remote_image_url = f'https://drive.google.com/thumbnail?id={drive_id}&sz=w1600'
            file_url = f'https://drive.google.com/file/d/{drive_id}/view'
            cached_path = cache_drive_certificate_image(drive_id) if download_certs else ''
            image_url = cached_path or f'/api/cert-image?id={urllib.parse.quote(drive_id)}'

        items.append({
            'category': category,
            'title': title,
            'issuer': row.get('issuer', ''),
            'date': row.get('date', ''),
            'summary': row.get('summary', ''),
            'credential_url': row.get('credential url') or row.get('credential_url') or '',
            'image_url': image_url,
            'remote_image_url': remote_image_url,
            'file_url': file_url,
        })

    items.reverse()
    return {
        'source': 'google-sheet-csv',
        'configured': True,
        'synced_at': datetime.now(timezone.utc).isoformat(),
        'items': items,
    }


def sync_activities():
    if not ACTIVITIES_SHEET_CSV_URL:
        print("Skipped Activities sync (ACTIVITIES_SHEET_CSV_URL not set)")
        return ('skipped', 'ACTIVITIES_SHEET_CSV_URL not configured')

    out = fetch_activities_data(ACTIVITIES_SHEET_CSV_URL)
    write_json_atomic('data/activities.json', out)
    msg = f"{len(out['items'])} entries"
    print(f"Synced Activities: {msg}")
    return ('success', msg)


def build_snapshot_js():
    keys = ('github', 'pinterest', 'lastfm', 'trakt', 'spotify', 'books', 'activities')
    bundle = {}
    for k in keys:
        path = os.path.join('data', f'{k}.json')
        if os.path.exists(path):
            try:
                with open(path, 'r', encoding='utf-8') as f:
                    bundle[k] = json.load(f)
            except Exception as exc:
                print(f'Skipping {path} in snapshot.js:', exc)

    js_content = (
        '// Auto-generated static data snapshot for offline/file:// fallback.\n'
        '// Updated by scripts/sync_feeds.py\n'
        f'window.__PORTFOLIO_DATA__ = {json.dumps(bundle, indent=2, ensure_ascii=False)};\n'
    )
    write_text_atomic('data/snapshot.js', js_content)
    print('Built data/snapshot.js')


def write_sync_report(results):
    print('\n=== Sync Summary ===')
    for name, status, detail in results:
        print(f'  [{status.upper():7s}] {name:10s} - {detail}')

    summary_path = os.getenv('GITHUB_STEP_SUMMARY', '').strip()
    if summary_path:
        try:
            lines = [
                '### Portfolio Feed Sync Summary',
                '',
                '| Feed | Status | Details |',
                '| --- | --- | --- |',
            ]
            for name, status, detail in results:
                safe_detail = str(detail).replace('|', '\\|')
                lines.append(f'| {name} | `{status.upper()}` | {safe_detail} |')
            with open(summary_path, 'a', encoding='utf-8') as f:
                f.write('\n'.join(lines) + '\n')
        except Exception as exc:
            print('Unable to write GITHUB_STEP_SUMMARY:', exc)


if __name__ == '__main__':
    results = []
    for step_name, step_fn in (
        ('GitHub', sync_github),
        ('Pinterest', sync_pinterest),
        ('Last.fm', sync_lastfm),
        ('Spotify', sync_spotify),
        ('Trakt', sync_trakt),
        ('Hardcover', sync_books),
        ('Activities', sync_activities),
    ):
        try:
            status, detail = step_fn()
            results.append((step_name, status, detail))
        except Exception as exc:
            print(f"FAILED {step_name} sync ({exc}); preserving last known snapshot.")
            results.append((step_name, 'failed', str(exc)))

    build_snapshot_js()
    write_sync_report(results)

    failed = [name for name, status, _ in results if status == 'failed']
    if failed:
        print(f"\nSync completed with {len(failed)} failure(s): {', '.join(failed)}")
        sys.exit(1)
