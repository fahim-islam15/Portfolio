// Vercel serverless function: /api/repos
// Fetches the public repos once and lets Vercel's CDN share the answer with every visitor
// (fresh for 15 min, then served stale while it refreshes), so the site never runs into
// GitHub's 60-requests-per-hour limit for anonymous visitors. An optional GITHUB_TOKEN
// environment variable in Vercel raises the limit further; it is never sent to the browser.
const USER = 'fahim-islam15';

module.exports = async (req, res) => {
  try {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'portfolio-site' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const r = await fetch(`https://api.github.com/users/${USER}/repos?per_page=100&sort=created`, { headers });
    if (!r.ok) throw new Error('GitHub ' + r.status);
    const repos = (await r.json()).map(({ name, description, html_url, language, topics, fork, private: priv, pushed_at, created_at }) =>
      ({ name, description, html_url, language, topics, fork, private: priv, pushed_at, created_at }));
    res.setHeader('Cache-Control', 's-maxage=900, stale-while-revalidate=86400');
    res.status(200).json(repos);
  } catch (e) {
    res.setHeader('Cache-Control', 's-maxage=60');
    res.status(502).json({ error: String(e.message || e) });
  }
};
