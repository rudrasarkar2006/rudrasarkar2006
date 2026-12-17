/* ==========================================================================
   Portfolio Integrations: GitHub, Last.fm, Trakt, Pinterest, Spotify, Books, Contact
   Supports Cloudflare Pages Functions (/api/*) with automatic fallback to data/*.json
   ========================================================================== */
(() => {
  'use strict';

  const META_REPOS = new Set(['rudrasarkar2006', 'rudrasarkar', 'Rudra-Sarkar-Surja']);
  const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;
  const FEED_LABELS = {
    lastfm: 'Last.fm',
    spotify: 'Spotify',
    trakt: 'Trakt',
    books: 'Hardcover',
    github: 'GitHub',
    pinterest: 'Pinterest',
    activities: 'Achievements',
  };
  const feedHealthMap = new Map();

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(rawUrl, allowRelative = false) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith('//')) return '';
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (allowRelative && /^(assets\/|\/api\/cert-image\?)/i.test(trimmed) && !trimmed.includes('..')) {
      return trimmed;
    }
    return '';
  }

  function formatRelativeDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function formatSyncAge(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 48) return `${diffHr}h ago`;
    const diffDays = Math.floor(diffHr / 24);
    return `${diffDays}d ago`;
  }

  function isSnapshotStale(iso) {
    if (!iso) return true;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return true;
    return Date.now() - ms > STALE_THRESHOLD_MS;
  }

  function describeHealth(entry) {
    if (!entry) return { cls: 'is-unavailable', text: 'Checking...' };
    const age = formatSyncAge(entry.syncedAt);
    if (entry.state === 'live') {
      return { cls: 'is-live', text: `Live${age ? ` · ${age}` : ''}` };
    }
    if (entry.state === 'stale') {
      return { cls: 'is-stale', text: `Stale snapshot${age ? ` · ${age}` : ''}` };
    }
    if (entry.state === 'snapshot') {
      return { cls: 'is-snapshot', text: `Snapshot${age ? ` · ${age}` : ''}` };
    }
    return { cls: 'is-unavailable', text: 'Unavailable' };
  }

  function renderSingleFeedPill(el, key) {
    if (!el || !feedHealthMap.has(key)) return;
    const entry = feedHealthMap.get(key);
    const desc = describeHealth(entry);
    el.hidden = false;
    el.className = `feed-pill ${desc.cls}`;
    el.innerHTML = `<span class="feed-pill-dot" aria-hidden="true"></span><span>${escapeHtml(desc.text)}</span>`;
  }

  function renderFeedHealthUI() {
    renderSingleFeedPill(document.getElementById('projects-feed-status'), 'github');
    renderSingleFeedPill(document.getElementById('gallery-feed-status'), 'pinterest');
    renderSingleFeedPill(document.getElementById('activities-feed-status'), 'activities');

    const panel = document.getElementById('feed-health-panel');
    const list = document.getElementById('feed-health-list');
    const summary = document.getElementById('feed-health-summary');
    if (!panel || !list) return;

    const entries = Array.from(feedHealthMap.values());
    if (!entries.length) return;

    const liveCount = entries.filter((e) => e.state === 'live').length;
    const staleCount = entries.filter((e) => e.state === 'stale').length;
    const unavailCount = entries.filter((e) => e.state === 'unavailable').length;

    if (summary) {
      const parts = [];
      if (liveCount) parts.push(`${liveCount} live`);
      const snapCount = entries.filter((e) => e.state === 'snapshot').length;
      if (snapCount) parts.push(`${snapCount} snapshot`);
      if (staleCount) parts.push(`${staleCount} stale`);
      if (unavailCount) parts.push(`${unavailCount} unavailable`);
      summary.textContent = parts.join(' · ') || 'Active';
    }

    list.innerHTML = entries
      .map((entry) => {
        const desc = describeHealth(entry);
        return `
          <div class="feed-health-item">
            <span class="feed-health-name">${escapeHtml(entry.label)}</span>
            <span class="feed-pill ${desc.cls}">
              <span class="feed-pill-dot" aria-hidden="true"></span>
              <span>${escapeHtml(desc.text)}</span>
            </span>
          </div>`;
      })
      .join('');
  }

  function recordFeedHealth(key, state, syncedAt = '') {
    if (!key) return;
    feedHealthMap.set(key, {
      key,
      label: FEED_LABELS[key] || key,
      state,
      syncedAt,
    });
    renderFeedHealthUI();
  }

  async function fetchWithFallback(apiPath, jsonPath, snapshotKey, opts = {}) {
    const isFileProtocol = window.location.protocol === 'file:';
    const isValid = typeof opts.isValid === 'function' ? opts.isValid : (d) => Boolean(d && d.configured !== false);
    const snapshotData =
      snapshotKey && window.__PORTFOLIO_DATA__ ? window.__PORTFOLIO_DATA__[snapshotKey] : null;

    if (!isFileProtocol && apiPath) {
      try {
        const res = await fetch(apiPath, { cache: 'no-store', headers: { Accept: 'application/json' } });
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const apiData = await res.json();
          if (res.ok && apiData && apiData.configured !== false && isValid(apiData)) {
            recordFeedHealth(snapshotKey, 'live', apiData.synced_at || new Date().toISOString());
            return apiData;
          }
        }
      } catch {
        // Fallback handled below
      }
    }

    if (!isFileProtocol && jsonPath) {
      try {
        const snapRes = await fetch(jsonPath, { cache: 'no-store' });
        if (snapRes.ok) {
          const snap = await snapRes.json();
          if (snap && snap.configured !== false && isValid(snap)) {
            const state = isSnapshotStale(snap.synced_at) ? 'stale' : 'snapshot';
            recordFeedHealth(snapshotKey, state, snap.synced_at || '');
            return snap;
          }
        }
      } catch {
        // Fallback handled below
      }
    }

    if (snapshotData && snapshotData.configured !== false && isValid(snapshotData)) {
      const state = isSnapshotStale(snapshotData.synced_at) ? 'stale' : 'snapshot';
      recordFeedHealth(snapshotKey, state, snapshotData.synced_at || '');
      return snapshotData;
    }

    recordFeedHealth(snapshotKey, 'unavailable', '');
    return null;
  }

  // --------------------------------------------------------------------------
  // 1. GitHub Projects (Home Pinned Preview, Pinned Grid & Full Repo Archive)
  // --------------------------------------------------------------------------
  const LANG_COLORS = {
    'C++': '#f34b7d',
    C: '#8b949e',
    HTML: '#e34c26',
    CSS: '#663399',
    JavaScript: '#f1e05a',
    PHP: '#4F5D95',
    Python: '#3572A5',
  };

  async function initGitHubRepos() {
    const homeList = document.getElementById('home-projects-list');
    const pinnedGrid = document.getElementById('pinned-projects');
    const pinnedCount = document.getElementById('pinned-count');
    const fullList = document.getElementById('projects-list');
    const filterContainer = document.getElementById('projects-filter');
    const countLabel = document.getElementById('projects-count');

    if (!homeList && !pinnedGrid && !fullList) return;

    const data = await fetchWithFallback('/api/github', 'data/github.json', 'github', {
      isValid: (d) => Array.isArray(d?.repos) || Array.isArray(d?.pinned),
    });
    if (!data || (!Array.isArray(data.repos) && !Array.isArray(data.pinned))) {
      const msg = '<p class="empty-state">Unable to load repositories right now. Visit <a href="https://github.com/rudrasarkar2006" target="_blank" rel="noopener noreferrer" class="btn-text">github.com/rudrasarkar2006</a>.</p>';
      if (homeList) homeList.innerHTML = msg;
      if (pinnedGrid) pinnedGrid.innerHTML = msg;
      if (fullList) fullList.innerHTML = msg;
      return;
    }

    const codeRepos = (data.repos || []).filter((r) => !r.fork && !META_REPOS.has(r.name));
    const totalPublic = Math.max(Number(data.profile?.public_repos || 0), (data.repos || []).length, codeRepos.length);
    const pinnedRepos = Array.isArray(data.pinned) && data.pinned.length ? data.pinned : codeRepos.slice(0, 6);

    // Render Home Preview (Top pinned repos from GitHub)
    if (homeList) {
      const featured = pinnedRepos.slice(0, 4);
      homeList.innerHTML = featured
        .map((repo) => {
          const repoHref = safeUrl(repo.html_url) || 'https://github.com/rudrasarkar2006';
          return `
          <a href="${escapeHtml(repoHref)}" target="_blank" rel="noopener noreferrer" class="project-row">
            <div>
              <span class="project-row-title">${escapeHtml(repo.name.replace(/-/g, ' '))}</span>
              <span class="block mono-label accent-label" style="margin-top:0.25rem;">Pinned · ${escapeHtml(repo.language || 'Repository')}</span>
            </div>
            <p style="margin:0;color:var(--text-secondary);font-size:0.9rem;">
              ${escapeHtml(repo.description || 'Source code and documentation available on GitHub.')}
            </p>
            <span class="mono-label">${repo.pushed_at ? formatRelativeDate(repo.pushed_at) : 'GitHub'} <i class="fa-solid fa-arrow-up-right-from-square" style="margin-left:0.35rem;"></i></span>
          </a>`;
        })
        .join('');
    }

    // Render Pinned Projects Grid on projects.html
    if (pinnedGrid) {
      if (pinnedCount) pinnedCount.textContent = `${pinnedRepos.length} pinned on GitHub`;
      if (!pinnedRepos.length) {
        pinnedGrid.innerHTML = '<div class="empty-state"><p>No pinned repositories found on GitHub.</p></div>';
      } else {
        pinnedGrid.innerHTML = pinnedRepos
          .map((repo) => {
            const repoHref = safeUrl(repo.html_url) || 'https://github.com/rudrasarkar2006';
            const dotColor = LANG_COLORS[repo.language] || 'var(--accent-soft)';
            const topicsHtml = (repo.topics || [])
              .slice(0, 4)
              .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
              .join('');
            return `
            <article class="pinned-card">
              <div>
                <div class="pinned-card-head">
                  <span class="mono-label accent-label"><i class="fa-solid fa-thumbtack" aria-hidden="true" style="margin-right:0.35rem;"></i>Pinned</span>
                  ${
                    repo.language
                      ? `<span class="lang-badge"><span class="lang-dot" style="background:${dotColor};"></span>${escapeHtml(repo.language)}</span>`
                      : ''
                  }
                </div>
                <h3 class="heading-md" style="margin-top:0.85rem;font-size:1.15rem;word-break:break-word;">
                  <a href="${escapeHtml(repoHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repo.name)}</a>
                </h3>
                <p style="margin:0.65rem 0 0;color:var(--text-secondary);font-size:0.88rem;line-height:1.6;">
                  ${escapeHtml(repo.description || 'Source code and documentation hosted on GitHub.')}
                </p>
                ${topicsHtml ? `<div class="tag-list" style="margin-top:0.9rem;">${topicsHtml}</div>` : ''}
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;padding-top:0.9rem;border-top:1px solid var(--border);">
                <span class="mono-label">
                  ${repo.stargazers_count > 0 ? `★ ${repo.stargazers_count} · ` : ''}${repo.pushed_at ? formatRelativeDate(repo.pushed_at) : 'GitHub'}
                </span>
                <a href="${escapeHtml(repoHref)}" target="_blank" rel="noopener noreferrer" class="btn-text" style="font-size:0.82rem;">
                  <span>Repository</span>
                  <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:0.7rem;"></i>
                </a>
              </div>
            </article>`;
          })
          .join('');
      }
    }

    // Render Full Projects Page with Language Filtering
    if (fullList) {
      const namedLangs = [...new Set(codeRepos.map((r) => r.language).filter(Boolean))];
      const hasOther = codeRepos.some((r) => !r.language);
      const languages = ['All', ...namedLangs, ...(hasOther ? ['Other'] : [])];
      let activeLang = 'All';

      function renderProjects() {
        const filtered =
          activeLang === 'All'
            ? codeRepos
            : activeLang === 'Other'
              ? codeRepos.filter((r) => !r.language)
              : codeRepos.filter((r) => r.language === activeLang);
        if (countLabel) {
          const noun = filtered.length === 1 ? 'repository' : 'repositories';
          if (activeLang === 'All' && totalPublic > codeRepos.length) {
            countLabel.textContent = `${filtered.length} original ${noun} (of ${totalPublic} public on GitHub)`;
          } else if (activeLang !== 'All') {
            countLabel.textContent = `${filtered.length} ${noun} · ${activeLang}`;
          } else {
            countLabel.textContent = `${filtered.length} public ${noun}`;
          }
        }

        if (!filtered.length) {
          fullList.innerHTML = '<div class="empty-state"><p>No repositories match this filter.</p></div>';
          return;
        }

        fullList.innerHTML = filtered
          .map((repo) => {
            const repoHref = safeUrl(repo.html_url) || 'https://github.com/rudrasarkar2006';
            const topicsHtml = (repo.topics || [])
              .slice(0, 4)
              .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
              .join('');
            return `
            <article class="project-row">
              <div>
                <h2 class="project-row-title" style="margin:0;">
                  <a href="${escapeHtml(repoHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repo.name)}</a>
                </h2>
                <div style="margin-top:0.45rem;display:flex;gap:0.75rem;align-items:center;">
                  <span class="mono-label accent-label">${escapeHtml(repo.language || 'General')}</span>
                  ${repo.stargazers_count > 0 ? `<span class="mono-label">★ ${repo.stargazers_count}</span>` : ''}
                </div>
              </div>
              <div>
                <p style="margin:0;color:var(--text-secondary);font-size:0.92rem;">
                  ${escapeHtml(repo.description || 'Repository hosted on GitHub — open to inspect source files and README.')}
                </p>
                ${topicsHtml ? `<div class="tag-list" style="margin-top:0.75rem;">${topicsHtml}</div>` : ''}
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-start;gap:0.45rem;">
                <span class="mono-label">Updated ${formatRelativeDate(repo.pushed_at)}</span>
                <a href="${escapeHtml(repoHref)}" target="_blank" rel="noopener noreferrer" class="btn-text">
                  View on GitHub <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:0.72rem;"></i>
                </a>
              </div>
            </article>`;
          })
          .join('');
      }

      if (filterContainer) {
        filterContainer.innerHTML = languages
          .map(
            (lang) =>
              `<button type="button" class="filter-btn ${lang === activeLang ? 'is-active' : ''}" data-lang="${escapeHtml(lang)}">${escapeHtml(lang)}</button>`
          )
          .join('');

        filterContainer.addEventListener('click', (e) => {
          const btn = e.target.closest('button[data-lang]');
          if (!btn) return;
          activeLang = btn.dataset.lang;
          filterContainer.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
          renderProjects();
        });
      }

      renderProjects();
    }
  }

  // --------------------------------------------------------------------------
  // 2. Last.fm Listening Activity (Official API or Public RSS Bridge Fallback)
  // --------------------------------------------------------------------------
  function cleanLastFmArt(url) {
    if (
      !url ||
      !String(url).trim() ||
      url.includes('2a96cbd8b46e442fc41c2b86b821562f') ||
      url.includes('assets/images/logo.png')
    ) {
      return '';
    }
    return url;
  }

  function renderTrackThumb(url, alt, isLarge = false) {
    const clean = safeUrl(cleanLastFmArt(url));
    const placeholderClass = isLarge ? 'track-art-placeholder' : 'track-art-placeholder-sm';
    const placeholderHtml = `<span class="${placeholderClass}" aria-hidden="true"><i class="fa-solid fa-music"></i></span>`;
    if (!clean) {
      return placeholderHtml;
    }
    const imgAttrs = isLarge
      ? 'class="track-art"'
      : 'style="width:36px;height:36px;border-radius:4px;object-fit:cover;background:#14121b;flex-shrink:0;"';
    const hiddenPlaceholder = `<span class="${placeholderClass}" aria-hidden="true" style="display:none;"><i class="fa-solid fa-music"></i></span>`;
    return `<img src="${escapeHtml(clean)}" alt="${escapeHtml(alt)}" ${imgAttrs} loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';">${hiddenPlaceholder}`;
  }

  function formatPlayedTime(raw) {
    if (!raw) return 'Recent';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw;
    const diffMins = Math.round((Date.now() - d.getTime()) / 60000);
    if (diffMins >= 0 && diffMins < 1) return 'Just now';
    if (diffMins > 0 && diffMins < 60) return `${diffMins}m ago`;
    if (diffMins >= 60 && diffMins < 1440) return `${Math.floor(diffMins / 60)}h ago`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  async function initLastFm() {
    const container = document.getElementById('lastfm-widget');
    const homePreview = document.getElementById('home-music-status');
    if (!container && !homePreview) return;

    let hasRenderedTracks = false;

    function isFreshNowPlaying(track, syncedAt) {
      if (!track || !track.nowplaying) return false;
      if (!syncedAt) return true;
      const ageMs = Date.now() - Date.parse(syncedAt);
      return Number.isNaN(ageMs) || ageMs <= 10 * 60 * 1000;
    }

    async function loadAndRender(isManualRefresh = false) {
      const cacheBust = window.location.protocol !== 'file:' ? `?t=${Date.now()}` : '';
      const data = await fetchWithFallback(`/api/lastfm${cacheBust}`, `data/lastfm.json${cacheBust}`, 'lastfm', {
        isValid: (d) => Boolean(d?.configured && Array.isArray(d?.tracks) && d.tracks.length),
      });

      if (!data || !data.configured || !Array.isArray(data.tracks) || !data.tracks.length) {
        if (hasRenderedTracks) {
          const btn = document.getElementById('lastfm-refresh-btn');
          if (btn) {
            btn.disabled = false;
            const span = btn.querySelector('span');
            if (span) span.textContent = 'Refresh';
          }
          if (isManualRefresh && typeof window.showToast === 'function') {
            window.showToast('Unable to refresh Last.fm right now');
          }
          return;
        }
        if (homePreview) {
          homePreview.textContent = 'View listening activity on Last.fm (@rudrasarkar2006)';
        }
        if (container) {
          container.innerHTML = `
            <div class="empty-state">
              <p><strong>Unable to reach Last.fm listening feed right now.</strong></p>
              <a href="https://www.last.fm/user/rudrasarkar2006" target="_blank" rel="noopener noreferrer" class="btn-text">
                Open Last.fm Profile (@rudrasarkar2006) <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:0.75rem;"></i>
              </a>
            </div>`;
        }
        return;
      }

      hasRenderedTracks = true;
      const latest = data.tracks[0];
      const healthEntry = feedHealthMap.get('lastfm');
      const liveNow = healthEntry?.state === 'live' && isFreshNowPlaying(latest, data.synced_at);
      const profileHref = safeUrl(data.profile_url) || 'https://www.last.fm/user/rudrasarkar2006';

      if (homePreview) {
        homePreview.textContent = `${liveNow ? 'Now playing: ' : 'Last played: '}${latest.name} — ${latest.artist}`;
      }

      if (container) {
        const recentHtml = data.tracks
          .slice(1, 6)
          .map((t) => {
            const trackUrl = safeUrl(t.url) || profileHref;
            return `
            <li class="feed-row">
              <div style="display:flex;align-items:center;gap:0.75rem;min-width:0;flex:1;">
                ${renderTrackThumb(t.image, '', false)}
                <div style="min-width:0;">
                  <div class="feed-primary" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                    <a href="${escapeHtml(trackUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.name)}</a>
                  </div>
                  <div class="feed-secondary" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                    ${escapeHtml(t.artist)}${t.album ? ` · ${escapeHtml(t.album)}` : ''}
                  </div>
                </div>
              </div>
              <span class="feed-meta">${escapeHtml(formatPlayedTime(t.played_at))}</span>
            </li>`;
          })
          .join('');

        const artistsHtml = (data.top_artists || [])
          .map((a) => `<span class="tag">${escapeHtml(a.name)} (${a.playcount})</span>`)
          .join('');

        const scrobbleMeta = data.stats?.playcount
          ? `${Number(data.stats.playcount).toLocaleString()} scrobbles · `
          : '';
        const sourceLabel = describeHealth(healthEntry).text;
        const latestUrl = safeUrl(latest.url) || profileHref;

        container.innerHTML = `
          <div class="track-highlight">
            ${renderTrackThumb(latest.image, latest.name, true)}
            <div style="min-width:0;flex:1;">
              <span class="mono-label ${liveNow ? 'accent-label' : ''}" style="display:inline-flex;align-items:center;gap:0.4rem;">
                ${liveNow ? '<span class="live-dot"></span><span>Currently Listening</span>' : '<span>Last Played</span>'}
              </span>
              <div class="feed-primary" style="margin-top:0.25rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                <a href="${escapeHtml(latestUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(latest.name)}</a>
              </div>
              <div class="feed-secondary" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(latest.artist)}${latest.album ? ` — ${escapeHtml(latest.album)}` : ''}</div>
            </div>
          </div>
          ${recentHtml ? `<ul class="feed-list">${recentHtml}</ul>` : ''}
          ${artistsHtml ? `<div style="margin-top:1.25rem;"><span class="mono-label" style="display:block;margin-bottom:0.5rem;">Top Artists (30d)</span><div class="tag-list">${artistsHtml}</div></div>` : ''}
          <div style="margin-top:1.1rem;padding-top:0.85rem;border-top:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
            <span class="mono-label">${escapeHtml(scrobbleMeta + sourceLabel)}</span>
            <button type="button" id="lastfm-refresh-btn" class="btn-text" style="background:none;border:0;padding:0;cursor:pointer;font-size:0.78rem;">
              <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
              <span>Refresh</span>
            </button>
          </div>
        `;

        const refreshBtn = document.getElementById('lastfm-refresh-btn');
        if (refreshBtn) {
          refreshBtn.addEventListener('click', () => {
            refreshBtn.disabled = true;
            const span = refreshBtn.querySelector('span');
            if (span) span.textContent = 'Syncing...';
            loadAndRender(true);
          });
        }
      }
    }

    await loadAndRender(false);

    // Auto-refresh every 20s on digital-life.html when hosted over HTTP/Cloudflare
    if (container && window.location.protocol !== 'file:') {
      setInterval(() => {
        if (document.visibilityState === 'visible') {
          loadAndRender(false);
        }
      }, 20000);
    }
  }

  // --------------------------------------------------------------------------
  // 3. Spotify Embeds (from data/spotify.json)
  // --------------------------------------------------------------------------
  async function initSpotify() {
    const container = document.getElementById('spotify-widget');
    if (!container) return;

    const data = await fetchWithFallback('/api/spotify', 'data/spotify.json', 'spotify', {
      isValid: (d) => Array.isArray(d?.embeds) && d.embeds.length > 0,
    });
    const profileUrl =
      safeUrl(data?.profile_url) || 'https://open.spotify.com/user/31ujigexrj3mhdubdz7xvi76d66e';
    const embeds = (data?.embeds || [])
      .map((item) => {
        const parsed = parseSpotifyEmbed(item.url || item);
        if (!parsed) return null;
        return {
          ...parsed,
          label: item.label || item.title || parsed.defaultLabel,
          title: item.title || item.label || parsed.defaultLabel,
          subtitle: item.subtitle || parsed.defaultSubtitle,
          rawUrl: typeof item === 'string' ? item : item.url,
          height: Number(item.height) || parsed.defaultHeight,
        };
      })
      .filter(Boolean);

    if (!embeds.length) {
      container.innerHTML = `
        <div class="empty-state">
          <p><strong>No Spotify playlists added yet.</strong></p>
          <p>Add your selected Spotify playlist or track URLs into <code>data/spotify.json</code> to render clean native Spotify players here.</p>
          <a href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener noreferrer" class="btn-text">
            Open Spotify Profile <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:0.75rem;"></i>
          </a>
        </div>`;
      return;
    }

    let activeIndex = 0;

    function renderActive() {
      const current = embeds[activeIndex] || embeds[0];
      const tabsHtml =
        embeds.length > 1
          ? `<div class="filter-bar filter-bar-compact" role="tablist" aria-label="Spotify playlists">
              ${embeds
                .map(
                  (item, idx) => `
                  <button type="button"
                          class="filter-btn${idx === activeIndex ? ' is-active' : ''}"
                          role="tab"
                          aria-selected="${idx === activeIndex ? 'true' : 'false'}"
                          data-spotify-idx="${idx}">
                    ${escapeHtml(item.label)}
                  </button>`
                )
                .join('')}
            </div>`
          : '';

      container.innerHTML = `
        ${tabsHtml}
        <div class="spotify-frame-wrap">
          <iframe src="${escapeHtml(current.embedUrl)}?utm_source=generator&theme=0"
                  height="${current.height}"
                  allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                  loading="lazy"
                  title="${escapeHtml(current.title || 'Spotify embed')}"></iframe>
        </div>
        <div style="margin-top:1.1rem;padding-top:0.85rem;border-top:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
          <span class="mono-label">${escapeHtml(current.subtitle || current.title)}</span>
          <a href="${escapeHtml(safeUrl(current.rawUrl) || profileUrl)}" target="_blank" rel="noopener noreferrer" class="btn-text" style="font-size:0.78rem;">
            <span>Open in Spotify</span>
            <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
          </a>
        </div>`;

      container.querySelectorAll('[data-spotify-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-spotify-idx'));
          if (!Number.isNaN(idx) && idx !== activeIndex) {
            activeIndex = idx;
            renderActive();
          }
        });
      });
    }

    renderActive();
  }

  function parseSpotifyEmbed(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const match = rawUrl.match(
      /open\.spotify\.com\/(?:embed\/)?(playlist|album|track|artist|episode|show)\/([a-zA-Z0-9]+)/
    );
    if (!match) return null;
    const type = match[1];
    const id = match[2];
    const compact = type === 'track' || type === 'episode';
    return {
      type,
      id,
      embedUrl: `https://open.spotify.com/embed/${type}/${id}`,
      defaultHeight: compact ? 152 : 352,
      defaultLabel: type.charAt(0).toUpperCase() + type.slice(1),
      defaultSubtitle: `Public ${type} on Spotify`,
    };
  }

  // --------------------------------------------------------------------------
  // 4. Trakt Movies, Ratings & TV Shows (No Episodes)
  // --------------------------------------------------------------------------
  function renderStarIcons(fiveScale, scoreLabel, ariaLabel) {
    let starsHtml = '';
    for (let i = 1; i <= 5; i += 1) {
      if (fiveScale >= i) {
        starsHtml += '<i class="fa-solid fa-star" aria-hidden="true"></i>';
      } else if (fiveScale >= i - 0.5) {
        starsHtml += '<i class="fa-solid fa-star-half-stroke" aria-hidden="true"></i>';
      } else {
        starsHtml += '<i class="fa-regular fa-star" aria-hidden="true"></i>';
      }
    }
    return `
      <div class="rating-row">
        <span class="rating-stars" aria-label="${escapeHtml(ariaLabel)}">${starsHtml}</span>
        <span class="rating-score">${escapeHtml(scoreLabel)}</span>
      </div>`;
  }

  function renderTraktStars(rating) {
    if (typeof rating !== 'number' || rating <= 0) {
      return '<div class="rating-row"><span class="rating-unrated">Not rated yet</span></div>';
    }
    return renderStarIcons(rating / 2, `${rating}/10`, `Rated ${rating} out of 10`);
  }

  function renderTraktCard(item) {
    const typeLabel = item.type === 'show' ? 'TV SHOW' : 'MOVIE';
    const yearText = item.year || (/^\d{4}$/.test(item.subtitle || '') ? item.subtitle : '');
    const iconClass = item.type === 'show' ? 'fa-tv' : 'fa-film';
    const cleanPoster = safeUrl(item.poster);
    const cleanItemUrl = safeUrl(item.url) || 'https://trakt.tv/users/rudrasarkar2006';
    const fallbackIcon = `<span class="mono-label" style="display:none;flex-direction:column;align-items:center;gap:0.4rem;"><i class="fa-solid ${iconClass}" aria-hidden="true"></i><span>${typeLabel}</span></span>`;
    const posterHtml = cleanPoster
      ? `<img src="${escapeHtml(cleanPoster)}" alt="${escapeHtml(item.title)}" loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';">${fallbackIcon}`
      : `<span class="mono-label" style="display:inline-flex;flex-direction:column;align-items:center;gap:0.4rem;"><i class="fa-solid ${iconClass}" aria-hidden="true"></i><span>${typeLabel}</span></span>`;

    return `
      <a href="${escapeHtml(cleanItemUrl)}" target="_blank" rel="noopener noreferrer" class="media-card" title="${escapeHtml(item.title)}">
        <div class="media-poster">${posterHtml}</div>
        <div class="media-info">
          <div class="feed-primary" style="font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(item.title)}</div>
          <div class="feed-secondary" style="font-size:0.75rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(yearText || (item.type === 'show' ? 'TV Series' : 'Movie'))}</div>
          ${renderTraktStars(item.rating)}
        </div>
      </a>`;
  }

  async function initTrakt() {
    const container = document.getElementById('trakt-widget');
    const homePreview = document.getElementById('home-trakt-status');
    if (!container && !homePreview) return;

    const data = await fetchWithFallback('/api/trakt', 'data/trakt.json', 'trakt', {
      isValid: (d) =>
        Boolean(
          d?.configured &&
            ((Array.isArray(d.movies) && d.movies.length) ||
              (Array.isArray(d.shows) && d.shows.length) ||
              (Array.isArray(d.history) && d.history.length))
        ),
    });
    const movies = Array.isArray(data?.movies)
      ? data.movies
      : Array.isArray(data?.history)
        ? data.history.filter((i) => i.type === 'movie')
        : [];
    const shows = Array.isArray(data?.shows) ? data.shows : [];

    if (!data || !data.configured || (!movies.length && !shows.length)) {
      if (homePreview) {
        homePreview.textContent = 'Connect TRAKT_CLIENT_ID in Cloudflare or GitHub Secrets for live movie & TV logs';
      }
      if (container) {
        container.innerHTML = `
          <div class="empty-state">
            <p><strong>Trakt Client ID not configured yet.</strong></p>
            <p>Add <code>TRAKT_CLIENT_ID</code> in Cloudflare Pages environment variables or GitHub Secrets to display your watched movies, ratings, and TV shows securely.</p>
            <a href="https://app.trakt.tv/profile/rudrasarkar2006/history?mode=movie" target="_blank" rel="noopener noreferrer" class="btn-text">
              View Movie History on Trakt <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:0.75rem;"></i>
            </a>
          </div>`;
      }
      return;
    }

    const latest = (data.history && data.history[0]) || movies[0] || shows[0];
    if (homePreview && latest) {
      const year = latest.year || latest.subtitle || '';
      const score = typeof latest.rating === 'number' ? ` · ${latest.rating}/10 ★` : '';
      homePreview.textContent = `${latest.title}${year ? ` (${year})` : ''}${score}`;
    }

    if (!container) return;

    const ratedAll = [...movies, ...shows]
      .filter((item) => typeof item.rating === 'number' && item.rating > 0)
      .sort((a, b) => (b.rating - a.rating) || (b.activity_at || '').localeCompare(a.activity_at || ''));

    const stats = data.stats || {};
    const movieCount = Math.max(stats.movies_watched || 0, movies.length);
    const showCount = Math.max(stats.shows_watched || 0, shows.length);
    const ratedCount = stats.rated_count ?? ratedAll.length;
    const avgScore =
      stats.avg_rating ??
      (ratedAll.length
        ? Number((ratedAll.reduce((sum, i) => sum + i.rating, 0) / ratedAll.length).toFixed(1))
        : null);

    let activeTab = 'all';

    function renderView() {
      const totalCount = movies.length + shows.length;
      const statsHtml = `
        <div class="tag-list" style="margin-bottom:1.15rem;">
          <span class="tag">${movieCount} Movies</span>
          <span class="tag">${showCount} TV Shows</span>
          ${ratedCount ? `<span class="tag">${ratedCount} Rated${avgScore ? ` · Avg ${avgScore}/10 ★` : ''}</span>` : ''}
        </div>`;

      const tabs = [
        { id: 'all', label: `All (${totalCount})` },
        { id: 'movies', label: `Movies (${movies.length})` },
        { id: 'shows', label: `TV Shows (${shows.length})` },
      ];
      if (ratedAll.length) {
        tabs.push({ id: 'top', label: `Top Rated (${ratedAll.length})` });
      }

      const tabsHtml = `
        <div class="filter-bar" role="tablist" aria-label="Filter Trakt library" style="margin-bottom:1.5rem;">
          ${tabs
            .map(
              (tab) => `
              <button type="button"
                      class="filter-btn${activeTab === tab.id ? ' is-active' : ''}"
                      role="tab"
                      aria-selected="${activeTab === tab.id ? 'true' : 'false'}"
                      data-trakt-tab="${tab.id}">
                ${escapeHtml(tab.label)}
              </button>`
            )
            .join('')}
        </div>`;

      let bodyHtml = '';
      if (activeTab === 'all') {
        if (movies.length) {
          bodyHtml += `
            <div class="trakt-group">
              <div class="trakt-group-header">
                <h3 class="heading-md" style="font-size:1.15rem;">Movies</h3>
                <span class="mono-label">${movies.length} Titles</span>
              </div>
              <div class="media-grid">${movies.map(renderTraktCard).join('')}</div>
            </div>`;
        }
        if (shows.length) {
          bodyHtml += `
            <div class="trakt-group">
              <div class="trakt-group-header">
                <h3 class="heading-md" style="font-size:1.15rem;">TV Shows</h3>
                <span class="mono-label">${shows.length} Series</span>
              </div>
              <div class="media-grid">${shows.map(renderTraktCard).join('')}</div>
            </div>`;
        }
      } else if (activeTab === 'movies') {
        bodyHtml = `<div class="media-grid">${movies.map(renderTraktCard).join('')}</div>`;
      } else if (activeTab === 'shows') {
        bodyHtml = `<div class="media-grid">${shows.map(renderTraktCard).join('')}</div>`;
      } else if (activeTab === 'top') {
        bodyHtml = `<div class="media-grid">${ratedAll.map(renderTraktCard).join('')}</div>`;
      }

      container.innerHTML = `${statsHtml}${tabsHtml}${bodyHtml}`;

      container.querySelectorAll('[data-trakt-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextTab = btn.getAttribute('data-trakt-tab');
          if (nextTab && nextTab !== activeTab) {
            activeTab = nextTab;
            renderView();
          }
        });
      });
    }

    renderView();
  }

  // --------------------------------------------------------------------------
  // 5. GitHub Recent Activity (Digital Life Page)
  // --------------------------------------------------------------------------
  async function initGitHubActivity() {
    const container = document.getElementById('github-activity-widget');
    if (!container) return;

    const data = await fetchWithFallback('/api/github', 'data/github.json', 'github', {
      isValid: (d) => Array.isArray(d?.repos) || Array.isArray(d?.pinned) || Array.isArray(d?.events),
    });
    if (!data || !Array.isArray(data.events) || !data.events.length) {
      container.innerHTML = `
        <div class="empty-state">
          <p>No recent public GitHub events available right now.</p>
          <a href="https://github.com/rudrasarkar2006" target="_blank" rel="noopener noreferrer" class="btn-text">Visit GitHub Profile</a>
        </div>`;
      return;
    }

    const stats = data.profile || {};
    const eventsHtml = data.events
      .slice(0, 6)
      .map((ev) => {
        const evHref = safeUrl(ev.repo_url) || 'https://github.com/rudrasarkar2006';
        return `
        <li class="feed-row">
          <div>
            <div class="feed-primary">
              <a href="${escapeHtml(evHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ev.repo)}</a>
            </div>
            <div class="feed-secondary">${escapeHtml(ev.summary)}</div>
          </div>
          <span class="feed-meta">${formatRelativeDate(ev.created_at)}</span>
        </li>`;
      })
      .join('');

    container.innerHTML = `
      <div class="tag-list" style="margin-bottom:1rem;">
        <span class="tag">${stats.public_repos ?? 0} Public Repos</span>
        <span class="tag">${stats.followers ?? 0} Followers</span>
      </div>
      <ul class="feed-list">${eventsHtml}</ul>
    `;
  }

  // --------------------------------------------------------------------------
  // 6. Books / Hardcover Shelf (/api/books -> data/books.json)
  // --------------------------------------------------------------------------
  function renderBookThumb(coverUrl, title) {
    const cleanCover = safeUrl(coverUrl);
    const placeholder = '<span class="book-cover-placeholder" aria-hidden="true"><i class="fa-solid fa-book"></i></span>';
    if (!cleanCover) return placeholder;
    const hidden = '<span class="book-cover-placeholder" aria-hidden="true" style="display:none;"><i class="fa-solid fa-book"></i></span>';
    return `<img src="${escapeHtml(cleanCover)}" alt="${escapeHtml(title)}" class="book-cover" loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';">${hidden}`;
  }

  function formatBookScore(rating) {
    const clean = Number.isInteger(rating) ? String(rating) : rating.toFixed(1).replace(/\.0$/, '');
    return `${clean}/5`;
  }

  async function initBooks() {
    const container = document.getElementById('books-widget');
    const homePreview = document.getElementById('home-books-status');
    if (!container && !homePreview) return;

    const data = await fetchWithFallback('/api/books', 'data/books.json', 'books', {
      isValid: (d) => Array.isArray(d?.books) && d.books.length > 0,
    });
    const books = Array.isArray(data?.books) ? data.books : [];
    const profileUrl = safeUrl(data?.profile_url) || 'https://hardcover.app/@rudrasarkar2006';

    if (!books.length) {
      if (homePreview) {
        homePreview.textContent = 'Connect HARDCOVER_API_TOKEN in Cloudflare or GitHub Secrets to sync reading logs';
      }
      if (container) {
        container.innerHTML = `
          <div class="empty-state">
            <p><strong>Hardcover bookshelf not synced yet.</strong></p>
            <p>Add <code>HARDCOVER_API_TOKEN</code> in Cloudflare Pages environment variables or GitHub Secrets to stream your live reading shelves and ratings.</p>
            <a href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener noreferrer" class="btn-text">
              Open Hardcover Profile <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:0.75rem;"></i>
            </a>
          </div>`;
      }
      return;
    }

    const readingList = books.filter((b) => b.shelf === 'currently-reading');
    if (homePreview) {
      if (readingList.length) {
        homePreview.textContent = `Reading: ${readingList.map((b) => b.title.split(':')[0].trim()).slice(0, 2).join(' · ')} (${books.length} books)`;
      } else {
        homePreview.textContent = `${books[0].title} (${books.length} books tracked)`;
      }
    }

    if (!container) return;

    const shelfGroups = {
      all: books,
      reading: readingList,
      read: books.filter((b) => b.shelf === 'read'),
      want: books.filter((b) => b.shelf === 'want-to-read'),
      dnf: books.filter((b) => b.shelf === 'did-not-finish' || b.shelf === 'paused'),
    };

    const tabs = [
      { id: 'all', label: `All (${books.length})` },
      ...(shelfGroups.reading.length ? [{ id: 'reading', label: `Reading (${shelfGroups.reading.length})` }] : []),
      ...(shelfGroups.read.length ? [{ id: 'read', label: `Read (${shelfGroups.read.length})` }] : []),
      ...(shelfGroups.want.length ? [{ id: 'want', label: `Want to Read (${shelfGroups.want.length})` }] : []),
      ...(shelfGroups.dnf.length ? [{ id: 'dnf', label: `DNF (${shelfGroups.dnf.length})` }] : []),
    ];

    let activeShelf = 'all';

    function renderBooksView() {
      const list = shelfGroups[activeShelf] || books;
      const tabsHtml =
        tabs.length > 1
          ? `<div class="filter-bar filter-bar-compact" role="tablist" aria-label="Filter bookshelf">
              ${tabs
                .map(
                  (t) => `
                  <button type="button"
                          class="filter-btn${activeShelf === t.id ? ' is-active' : ''}"
                          role="tab"
                          aria-selected="${activeShelf === t.id ? 'true' : 'false'}"
                          data-book-shelf="${t.id}">
                    ${escapeHtml(t.label)}
                  </button>`
                )
                .join('')}
            </div>`
          : '';

      const rowsHtml = list
        .map((b) => {
          const shelfClass =
            b.shelf === 'currently-reading'
              ? 'tag tag-reading'
              : b.shelf === 'read'
                ? 'tag tag-read'
                : 'tag';
          const shelfText = b.shelf_label || b.shelf.replace(/-/g, ' ');
          const starsHtml =
            typeof b.rating === 'number' && b.rating > 0
              ? renderStarIcons(b.rating, formatBookScore(b.rating), `Rated ${formatBookScore(b.rating)}`)
              : '';
          const cleanBookUrl = safeUrl(b.url);
          const titleHtml = cleanBookUrl
            ? `<a href="${escapeHtml(cleanBookUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.title)}</a>`
            : escapeHtml(b.title);

          return `
            <li class="feed-row book-row">
              <div style="display:flex;align-items:center;gap:0.75rem;min-width:0;flex:1;">
                ${renderBookThumb(b.cover, b.title)}
                <div style="min-width:0;flex:1;">
                  <div class="feed-primary" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(b.title)}">${titleHtml}</div>
                  <div class="feed-secondary" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(b.author || 'Unknown author')}${b.year ? ` · ${escapeHtml(b.year)}` : ''}</div>
                  ${starsHtml}
                </div>
              </div>
              <span class="${shelfClass}" style="flex-shrink:0;">${escapeHtml(shelfText)}</span>
            </li>`;
        })
        .join('');

      container.innerHTML = `
        ${tabsHtml}
        <div class="books-scroll">
          <ul class="feed-list">${rowsHtml}</ul>
        </div>
        <div style="margin-top:1.1rem;padding-top:0.85rem;border-top:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
          <span class="mono-label">${books.length} Books · ${shelfGroups.reading.length} Reading · ${shelfGroups.read.length} Read</span>
          <a href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener noreferrer" class="btn-text" style="font-size:0.78rem;">
            <span>Open Library</span>
            <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
          </a>
        </div>`;

      container.querySelectorAll('[data-book-shelf]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-book-shelf');
          if (next && next !== activeShelf) {
            activeShelf = next;
            renderBooksView();
          }
        });
      });
    }

    renderBooksView();
  }

  // --------------------------------------------------------------------------
  // 7. Pinterest Photography & Travel Gallery
  // --------------------------------------------------------------------------
  async function initPinterest() {
    const grid = document.getElementById('pinterest-gallery');
    const countEl = document.getElementById('pinterest-count');
    const homePreview = document.getElementById('home-pinterest-preview');

    if (!grid && !homePreview) return;

    const data = await fetchWithFallback('/api/pinterest', 'data/pinterest.json', 'pinterest', {
      isValid: (d) => Array.isArray(d?.pins) && d.pins.length > 0,
    });
    const pins = data?.pins || [];

    if (!pins.length) {
      const fallback = `
        <div class="empty-state">
          <p>Unable to load Pinterest pins right now.</p>
          <a href="https://www.pinterest.com/rudrasarkar2006/" target="_blank" rel="noopener noreferrer" class="btn-text">Open Pinterest (@rudrasarkar2006)</a>
        </div>`;
      if (grid) grid.innerHTML = fallback;
      if (homePreview) homePreview.innerHTML = fallback;
      return;
    }

    if (countEl) countEl.textContent = `${pins.length} pins from @rudrasarkar2006`;

    const renderPinCards = (list) =>
      list
        .map((pin, idx) => {
          const pinImg = safeUrl(pin.image);
          const pinLink = safeUrl(pin.link) || 'https://www.pinterest.com/rudrasarkar2006/';
          if (!pinImg) return '';
          return `
          <button type="button" class="gallery-card"
                  data-pin-src="${escapeHtml(pinImg)}"
                  data-pin-title="${escapeHtml(pin.title || `Pinterest Pin ${idx + 1}`)}"
                  data-pin-link="${escapeHtml(pinLink)}">
            <img src="${escapeHtml(pinImg)}" alt="${escapeHtml(pin.title || 'Pinterest photography')}" loading="lazy">
            <div class="gallery-caption">
              <span class="mono-label accent-label">${escapeHtml(pin.title || 'Pinterest')}</span>
              <span class="block" style="font-size:0.78rem;color:#e4e4e7;margin-top:0.2rem;">Inspect frame</span>
            </div>
          </button>`;
        })
        .join('');

    function attachLightboxClicks(parent) {
      parent.addEventListener('click', (e) => {
        const card = e.target.closest('button[data-pin-src]');
        if (!card || typeof window.openLightbox !== 'function') return;
        window.openLightbox(card.dataset.pinSrc, card.dataset.pinTitle, card.dataset.pinLink);
      });
    }

    if (homePreview) {
      homePreview.innerHTML = renderPinCards(pins.slice(0, 4));
      attachLightboxClicks(homePreview);
    }

    if (grid) {
      grid.innerHTML = renderPinCards(pins);
      attachLightboxClicks(grid);
    }
  }

  // --------------------------------------------------------------------------
  // 8. Certifications, Achievements & Co-Curricular Activities (data/activities.json)
  // --------------------------------------------------------------------------
  async function initActivities() {
    const fullList = document.getElementById('activities-list');
    const filterBar = document.getElementById('activities-filter');
    const countLabel = document.getElementById('activities-count');
    const homePreview = document.getElementById('home-activities-preview');

    if (!fullList && !homePreview) return;

    const data = await fetchWithFallback('/api/activities', 'data/activities.json', 'activities', {
      isValid: (d) => Array.isArray(d?.items),
    });
    const items = Array.isArray(data?.items) ? data.items : [];

    const categoryLabels = {
      certification: 'Certification',
      achievement: 'Achievement',
      'co-curricular': 'Co-Curricular',
    };

    if (!items.length) {
      if (countLabel) countLabel.textContent = '0 entries yet';
      const emptyMarkup = `
        <div class="empty-state">
          <p><strong>No certifications, achievements, or co-curricular works added yet.</strong></p>
          <p>Add your verified records into <code>data/activities.json</code> (or share them with me to add) — they will automatically appear here and on your About page.</p>
        </div>`;
      if (fullList) fullList.innerHTML = emptyMarkup;
      if (homePreview) homePreview.innerHTML = emptyMarkup;
      return;
    }

    const renderRow = (item) => {
      const catKey = (item.category || 'certification').toLowerCase();
      const catLabel = categoryLabels[catKey] || item.category || 'Activity';
      const cleanImg = safeUrl(item.image_url, true);
      const cleanRemote = safeUrl(item.remote_image_url);
      const cleanCredUrl = safeUrl(item.credential_url);
      const extUrl = safeUrl(item.file_url) || cleanCredUrl;
      const mediaHtml = cleanImg
        ? `<button type="button" class="cert-media" data-cert-src="${escapeHtml(cleanImg)}" data-cert-title="${escapeHtml(item.title)}" data-cert-link="${escapeHtml(extUrl)}" aria-label="Expand certificate: ${escapeHtml(item.title)}">
            <img src="${escapeHtml(cleanImg)}" alt="${escapeHtml(item.title)}" data-fallback-src="${escapeHtml(cleanRemote)}" loading="lazy" referrerpolicy="no-referrer" onerror="if(this.dataset.fallbackSrc&&this.src!==this.dataset.fallbackSrc){this.src=this.dataset.fallbackSrc;this.dataset.fallbackSrc='';return;}this.closest('.cert-media').style.display='none';">
            <span class="cert-zoom-hint mono-label" aria-hidden="true"><i class="fa-solid fa-expand"></i><span>Expand</span></span>
          </button>`
        : '';
      const verifyHtml = cleanCredUrl
        ? `<div style="margin-top:auto;padding-top:0.5rem;">
            <a href="${escapeHtml(cleanCredUrl)}" target="_blank" rel="noopener noreferrer" class="btn-text" style="font-size:0.82rem;">Verify Credential <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:0.72rem;"></i></a>
          </div>`
        : '';

      return `
        <article class="cert-card">
          ${mediaHtml}
          <div class="cert-body">
            <div class="cert-meta">
              <span class="mono-label accent-label">${escapeHtml(catLabel)}</span>
              ${item.date ? `<span class="mono-label">${escapeHtml(item.date)}</span>` : ''}
            </div>
            <h3 class="project-row-title" style="margin:0.15rem 0 0;">${escapeHtml(item.title)}</h3>
            ${item.issuer ? `<p class="cert-issuer">${escapeHtml(item.issuer)}</p>` : ''}
            ${item.summary ? `<p class="cert-summary">${escapeHtml(item.summary)}</p>` : ''}
            ${verifyHtml}
          </div>
        </article>`;
    };

    function bindCertLightboxes(container) {
      container.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-cert-src]');
        if (!btn || typeof window.openLightbox !== 'function') return;
        window.openLightbox(btn.dataset.certSrc, btn.dataset.certTitle, btn.dataset.certLink || '');
      });
    }

    if (homePreview) {
      homePreview.innerHTML = `<div class="cert-grid cert-grid-3">${items.slice(0, 3).map(renderRow).join('')}</div>`;
      bindCertLightboxes(homePreview);
    }

    if (fullList) {
      const counts = items.reduce((acc, it) => {
        const k = (it.category || 'certification').toLowerCase();
        acc[k] = (acc[k] || 0) + 1;
        return acc;
      }, {});
      const filters = [
        { key: 'all', label: `All (${items.length})` },
        ...(counts.certification ? [{ key: 'certification', label: `Certifications (${counts.certification})` }] : []),
        ...(counts.achievement ? [{ key: 'achievement', label: `Achievements (${counts.achievement})` }] : []),
        ...(counts['co-curricular'] ? [{ key: 'co-curricular', label: `Co-Curricular (${counts['co-curricular']})` }] : []),
      ];
      let activeCategory = 'all';

      function renderFiltered() {
        const filtered =
          activeCategory === 'all'
            ? items
            : items.filter((it) => (it.category || '').toLowerCase() === activeCategory);

        if (countLabel) countLabel.textContent = `${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'}`;

        if (!filtered.length) {
          fullList.innerHTML = '<div class="empty-state"><p>No entries under this category yet.</p></div>';
          return;
        }
        fullList.innerHTML = `<div class="cert-grid">${filtered.map(renderRow).join('')}</div>`;
      }

      if (filterBar) {
        filterBar.innerHTML = filters
          .map(
            (f) =>
              `<button type="button" class="filter-btn ${f.key === activeCategory ? 'is-active' : ''}" data-activity-cat="${f.key}">${f.label}</button>`
          )
          .join('');

        filterBar.addEventListener('click', (e) => {
          const btn = e.target.closest('button[data-activity-cat]');
          if (!btn) return;
          activeCategory = btn.dataset.activityCat;
          filterBar.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
          renderFiltered();
        });
      }

      bindCertLightboxes(fullList);
      renderFiltered();
    }
  }

  // --------------------------------------------------------------------------
  // 8. Website-Themed Contact Form -> Google Form
  // --------------------------------------------------------------------------
  function initContactForm() {
    const form = document.getElementById('google-note-form');
    if (!form) return;

    const nameEl = document.getElementById('note-name');
    const emailEl = document.getElementById('note-email');
    const messageEl = document.getElementById('note-message');
    const honeypotEl = form.querySelector('input[name="_website"]');
    const submitBtn = document.getElementById('note-submit-btn');
    const statusEl = document.getElementById('note-status');
    const defaultBtnHtml = submitBtn ? submitBtn.innerHTML : 'Send Note';

    const FORM_FALLBACK_URL =
      'https://docs.google.com/forms/d/e/1FAIpQLSd_UyexCzelQ8c1owPWMrTKJs34fq854HqtY7-i7-NadmJ0QQ/viewform?usp=dialog';

    function setStatus(type, msg, withLinks = false) {
      if (!statusEl) return;
      statusEl.hidden = false;
      statusEl.className = `form-status ${type === 'success' ? 'is-success' : 'is-error'}`;
      const icon =
        type === 'success'
          ? '<i class="fa-solid fa-circle-check" style="color:var(--live);" aria-hidden="true"></i>'
          : '<i class="fa-solid fa-circle-exclamation" style="color:var(--accent-soft);" aria-hidden="true"></i>';
      const linksHtml = withLinks
        ? ` <span>Try <a href="${FORM_FALLBACK_URL}" target="_blank" rel="noopener noreferrer">Open Google Form</a> or email <a href="mailto:rudrasarkar2006@outlook.com">rudrasarkar2006@outlook.com</a>.</span>`
        : '';
      statusEl.innerHTML = `${icon}<span>${escapeHtml(msg)}${linksHtml}</span>`;
    }

    function clearInvalid() {
      [nameEl, emailEl, messageEl].forEach((el) => el && el.classList.remove('is-invalid'));
    }

    [nameEl, emailEl, messageEl].forEach((el) => {
      if (!el) return;
      el.addEventListener('input', () => {
        el.classList.remove('is-invalid');
        if (statusEl && !statusEl.hidden && statusEl.classList.contains('is-error')) {
          statusEl.hidden = true;
        }
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearInvalid();

      const name = (nameEl?.value || '').trim();
      const email = (emailEl?.value || '').trim();
      const message = (messageEl?.value || '').trim();
      const honeypot = (honeypotEl?.value || '').trim();

      if (!name) {
        if (nameEl) {
          nameEl.classList.add('is-invalid');
          nameEl.focus();
        }
        setStatus('error', 'Please enter your name before sending.');
        return;
      }

      if (email && emailEl && !emailEl.checkValidity()) {
        emailEl.classList.add('is-invalid');
        emailEl.focus();
        setStatus('error', 'Please enter a valid email address.');
        return;
      }

      if (honeypot) {
        form.reset();
        setStatus('success', 'Note sent — saved directly to Google Form.');
        return;
      }

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i><span>Sending...</span>';
      }
      if (statusEl) statusEl.hidden = true;

      try {
        if (window.location.protocol === 'file:') {
          setStatus(
            'error',
            'Direct form delivery cannot be verified when opened as a local file.',
            true
          );
          return;
        }

        const res = await fetch('/api/contact', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ name, email, message, _website: honeypot }),
        });

        const ctype = res.headers.get('content-type') || '';
        if (!ctype.includes('application/json')) {
          setStatus(
            'error',
            'Direct submission could not be verified on this static host.',
            true
          );
          return;
        }

        const data = await res.json();
        if (res.ok && data?.ok) {
          form.reset();
          setStatus('success', data.message || 'Note sent — delivery confirmed by Google Form.');
          if (typeof window.showToast === 'function') {
            window.showToast('Note sent!');
          }
          return;
        }

        setStatus(
          'error',
          data?.error || 'Direct delivery could not be verified.',
          res.status >= 500 || !data?.error
        );
      } catch {
        setStatus(
          'error',
          'Could not verify delivery right now.',
          true
        );
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = defaultBtnHtml;
        }
      }
    });
  }

  // Boot all relevant integrations present on current page
  initGitHubRepos();
  initLastFm();
  initSpotify();
  initTrakt();
  initGitHubActivity();
  initBooks();
  initPinterest();
  initActivities();
  initContactForm();
})();
