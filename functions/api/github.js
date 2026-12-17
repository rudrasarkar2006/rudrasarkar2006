/**
 * Cloudflare Pages Function: /api/github
 * Environment variables (optional):
 *   GITHUB_USERNAME (defaults to "rudrasarkar2006")
 *   GITHUB_TOKEN (recommended read-only token for official GraphQL pinnedItems query & higher rate limit)
 */
export async function onRequestGet({ env }) {
  const username = (env.GITHUB_USERNAME || 'rudrasarkar2006').trim();
  const token = (env.GITHUB_TOKEN || '').trim();

  const headers = {
    'User-Agent': 'RudraPortfolio/1.0',
    Accept: 'application/vnd.github+json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const [profileRes, reposRes, eventsRes] = await Promise.all([
      fetch(`https://api.github.com/users/${encodeURIComponent(username)}`, { headers }),
      fetch(`https://api.github.com/users/${encodeURIComponent(username)}/repos?sort=updated&per_page=100`, { headers }),
      fetch(`https://api.github.com/users/${encodeURIComponent(username)}/events/public?per_page=15`, { headers }),
    ]);

    if (!reposRes.ok) {
      throw new Error(`GitHub upstream returned ${reposRes.status}`);
    }

    const profile = profileRes.ok ? await profileRes.json() : {};
    const reposRaw = await reposRes.json();
    const eventsRaw = eventsRes.ok ? await eventsRes.json() : [];

    const repos = (reposRaw || []).map((rp) => ({
      name: rp.name,
      full_name: rp.full_name,
      html_url: rp.html_url,
      homepage: rp.homepage || '',
      description: rp.description || '',
      language: rp.language || '',
      topics: rp.topics || [],
      stargazers_count: rp.stargazers_count || 0,
      forks_count: rp.forks_count || 0,
      fork: Boolean(rp.fork),
      updated_at: rp.updated_at,
      pushed_at: rp.pushed_at,
    }));

    const pinned = await fetchPinnedRepos(username, token, repos);

    const events = (eventsRaw || []).slice(0, 10).map((ev) => {
      const repoName = ev.repo?.name || '';
      const type = ev.type || '';
      let summary = type.replace('Event', '');
      if (type === 'PushEvent') {
        const commits = ev.payload?.commits || [];
        const count = ev.payload?.size ?? commits.length;
        const msg = commits[0]?.message?.split('\n')[0] || '';
        summary = `Pushed ${count} commit(s)${msg ? `: ${msg}` : ''}`;
      } else if (type === 'CreateEvent') {
        summary = `Created ${ev.payload?.ref_type || 'repository'}`;
      } else if (type === 'WatchEvent') {
        summary = 'Starred repository';
      } else if (type === 'ForkEvent') {
        summary = 'Forked repository';
      }
      return {
        type,
        repo: repoName,
        repo_url: repoName ? `https://github.com/${repoName}` : '',
        summary,
        created_at: ev.created_at,
      };
    });

    return new Response(
      JSON.stringify({
        source: 'github',
        configured: true,
        pinned_source: token ? 'graphql' : 'public-profile',
        synced_at: new Date().toISOString(),
        profile: {
          login: profile.login || username,
          name: profile.name || 'Rudra Sarkar Surja',
          bio: profile.bio || '',
          public_repos: profile.public_repos ?? repos.length,
          followers: profile.followers ?? 0,
          following: profile.following ?? 0,
          html_url: profile.html_url || `https://github.com/${username}`,
        },
        pinned,
        repos,
        events,
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=60',
        },
      }
    );
  } catch {
    return new Response(JSON.stringify({ source: 'github', error: 'GitHub API unavailable' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}

async function fetchPinnedRepos(username, token, reposList) {
  if (token) {
    const query = `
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
    `;
    try {
      const res = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'RudraPortfolio/1.0',
        },
        body: JSON.stringify({ query, variables: { login: username } }),
      });
      if (res.ok) {
        const json = await res.json();
        const nodes = json?.data?.user?.pinnedItems?.nodes || [];
        if (nodes.length) {
          return nodes.map((n) => ({
            name: n.name,
            html_url: n.url,
            homepage: n.homepageUrl || '',
            description: n.description || '',
            language: n.primaryLanguage?.name || '',
            topics: (n.repositoryTopics?.nodes || []).map((t) => t?.topic?.name).filter(Boolean),
            stargazers_count: n.stargazerCount || 0,
            forks_count: n.forkCount || 0,
            pushed_at: n.pushedAt || '',
          }));
        }
      }
    } catch {
      // Fall back to public profile HTML lookup below
    }
  }

  try {
    const res = await fetch(`https://github.com/${encodeURIComponent(username)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) return [];
    const html = await res.text();
    const blocks = [...html.matchAll(/<li[^>]*pinned-item-list-item[^>]*>([\s\S]*?)<\/li>/gi)];
    const repoMap = new Map(reposList.map((r) => [r.name, r]));
    const pinned = [];

    for (const m of blocks.slice(0, 6)) {
      const blk = m[1];
      const nameMatch = blk.match(new RegExp(`href="/${username}/([^"/]+)"`, 'i'));
      if (!nameMatch) continue;
      const name = nameMatch[1];
      if (repoMap.has(name)) {
        pinned.push(repoMap.get(name));
      } else {
        const descMatch = blk.match(/<p[^>]*pinned-item-desc[^>]*>([\s\S]*?)<\/p>/i);
        const langMatch = blk.match(/itemprop="programmingLanguage"[^>]*>([^<]+)</i);
        pinned.push({
          name,
          html_url: `https://github.com/${username}/${name}`,
          homepage: '',
          description: descMatch ? descMatch[1].replace(/<[^>]+>/g, '').trim() : '',
          language: langMatch ? langMatch[1].trim() : '',
          topics: [],
          stargazers_count: 0,
          forks_count: 0,
          pushed_at: '',
        });
      }
    }
    return pinned;
  } catch {
    return [];
  }
}
