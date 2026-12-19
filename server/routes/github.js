import express from 'express';
import redisClient from '../redis.js';
import pool from '../db.js';
import authenticateToken from '../middleware/auth.js';

const router = express.Router();

function getGithubHeaders() {
  const headers = {
    'User-Agent': 'DevConnect-App',
    'Accept': 'application/vnd.github.v3+json'
  };
  const token = process.env.GITHUB_TOKEN || process.env.GITHUB_PAT;
  if (token && token.trim()) {
    headers['Authorization'] = `Bearer ${token.trim()}`;
  }
  return headers;
}

// GET public repositories for a given GitHub username
router.get('/:githubUsername/repos', async (req, res) => {
  try {
    let { githubUsername } = req.params;
    githubUsername = githubUsername
      .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
      .replace(/^@/, '')
      .replace(/\/$/, '')
      .trim();

    const cacheKey = `github-repos:${githubUsername}`;

    // Try checking Redis cache
    let cached = null;
    try {
      if (redisClient.isOpen) {
        cached = await redisClient.get(cacheKey);
      }
    } catch (cacheErr) {
      console.warn('Redis read error:', cacheErr.message);
    }

    if (cached) {
      console.log('Cache HIT for', githubUsername);
      return res.json(JSON.parse(cached));
    }

    console.log('Cache MISS for', githubUsername, '— calling GitHub API');

    const githubResponse = await fetch(`https://api.github.com/users/${githubUsername}/repos?sort=updated&per_page=10`, {
      headers: getGithubHeaders()
    });

    if (!githubResponse.ok) {
      const errJson = await githubResponse.json().catch(() => ({}));
      const isRateLimit = githubResponse.status === 403 || githubResponse.status === 429;
      return res.status(githubResponse.status).json({
        error: isRateLimit
          ? (errJson.message || 'GitHub API rate limit reached')
          : (errJson.message || 'Failed to fetch repositories from GitHub'),
        rateLimited: isRateLimit
      });
    }

    const data = await githubResponse.json();

    // Try setting Redis cache
    try {
      if (redisClient.isOpen) {
        await redisClient.setEx(cacheKey, 600, JSON.stringify(data));
      }
    } catch (cacheErr) {
      console.warn('Redis write error:', cacheErr.message);
    }

    return res.json(data);

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch GitHub repos' });
  }
});

// Authenticated repository selection used only for collaborator matching.
router.get('/matching-repositories', authenticateToken, async (req, res) => {
  try {
    const profileResult = await pool.query('SELECT social_links FROM profiles WHERE user_id = $1', [req.userId]);
    if (profileResult.rows.length === 0) return res.status(404).json({ error: 'Profile not found' });

    const match = (profileResult.rows[0].social_links || '').match(/github:([a-zA-Z0-9_-]+)/i);
    if (!match) return res.json({ github_username: null, available: [], selected_ids: [] });

    const githubUsername = match[1];
    const githubResponse = await fetch('https://api.github.com/users/' + encodeURIComponent(githubUsername) + '/repos?sort=updated&per_page=100', { headers: getGithubHeaders() });
    const githubData = await githubResponse.json().catch(() => []);
    if (!githubResponse.ok) {
      const message = githubData.message || 'Could not load public repositories from GitHub';
      return res.status(githubResponse.status).json({ error: message, rateLimited: githubResponse.status === 403 || githubResponse.status === 429 });
    }

    const available = githubData.filter(repo => repo && !repo.private).map(repo => ({
      id: String(repo.id),
      name: repo.name,
      full_name: repo.full_name,
      html_url: repo.html_url,
      description: repo.description || '',
      language: repo.language,
    }));
    const availableIds = available.map(repo => repo.id);
    await pool.query(
      'DELETE FROM collaborator_selected_repositories WHERE user_id = $1 AND NOT (repository_id = ANY($2::bigint[]))',
      [req.userId, availableIds]
    );
    const selectedResult = await pool.query(
      'SELECT repository_id FROM collaborator_selected_repositories WHERE user_id = $1 ORDER BY selected_at DESC',
      [req.userId]
    );

    return res.json({
      github_username: githubUsername,
      available,
      selected_ids: selectedResult.rows.map(row => String(row.repository_id)),
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to load matching repositories' });
  }
});

router.put('/matching-repositories', authenticateToken, async (req, res) => {
  const repoIds = req.body?.repository_ids;
  if (!Array.isArray(repoIds) || repoIds.length > 10 || repoIds.some(id => !/^\d+$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0)) {
    return res.status(400).json({ error: 'repository_ids must contain up to 10 valid public repository IDs' });
  }
  const uniqueIds = [...new Set(repoIds.map(id => String(id)))];
  if (uniqueIds.length !== repoIds.length) {
    return res.status(400).json({ error: 'repository_ids cannot contain duplicates' });
  }

  try {
    const profileResult = await pool.query('SELECT social_links FROM profiles WHERE user_id = $1', [req.userId]);
    if (profileResult.rows.length === 0) return res.status(404).json({ error: 'Profile not found' });
    const match = (profileResult.rows[0].social_links || '').match(/github:([a-zA-Z0-9_-]+)/i);
    if (!match) {
      if (uniqueIds.length > 0) {
        return res.status(409).json({ error: 'Connect a GitHub account before selecting repositories' });
      }
      await pool.query('DELETE FROM collaborator_selected_repositories WHERE user_id = $1', [req.userId]);
      return res.json({ selected_ids: [] });
    }

    const githubUsername = match[1];
    const githubResponse = await fetch('https://api.github.com/users/' + encodeURIComponent(githubUsername) + '/repos?sort=updated&per_page=100', { headers: getGithubHeaders() });
    const githubData = await githubResponse.json().catch(() => []);
    if (!githubResponse.ok) {
      const message = githubData.message || 'Could not verify public repositories with GitHub';
      return res.status(githubResponse.status).json({ error: message, rateLimited: githubResponse.status === 403 || githubResponse.status === 429 });
    }

    const repoById = new Map(githubData.filter(repo => repo && !repo.private && repo.owner?.login?.toLowerCase() === githubUsername.toLowerCase()).map(repo => [String(repo.id), repo]));
    if (uniqueIds.some(id => !repoById.has(id))) {
      return res.status(400).json({ error: 'Each selected repository must be public and belong to your connected GitHub profile' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'DELETE FROM collaborator_selected_repositories WHERE user_id = $1 AND NOT (repository_id = ANY($2::bigint[]))',
        [req.userId, uniqueIds]
      );
      for (const id of uniqueIds) {
        const repo = repoById.get(id);
        await client.query(
          `INSERT INTO collaborator_selected_repositories (user_id, repository_id, full_name, html_url, description, language)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (user_id, repository_id) DO UPDATE SET
             full_name = EXCLUDED.full_name, html_url = EXCLUDED.html_url,
             description = EXCLUDED.description, language = EXCLUDED.language, selected_at = now()`,
          [req.userId, id, repo.full_name, repo.html_url, repo.description || null, repo.language || null]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    return res.json({ selected_ids: uniqueIds });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to save matching repositories' });
  }
});
// POST sync GitHub profile and repos for authenticated user
router.post('/sync', authenticateToken, async (req, res) => {
  try {
    let { githubUsername, username, githubData, repos } = req.body;

    // Check existing user profile if username not explicitly passed
    const existingProfileRes = await pool.query(
      'SELECT * FROM profiles WHERE user_id = $1',
      [req.userId]
    );

    let existingProfile = existingProfileRes.rows[0] || null;

    if (!githubUsername && existingProfile && existingProfile.social_links) {
      const match = existingProfile.social_links.match(/github:([a-zA-Z0-9_-]+)/i);
      if (match && match[1]) {
        githubUsername = match[1];
      }
    }

    if (!githubUsername) {
      return res.status(400).json({ error: 'GitHub username is required to sync profile' });
    }

    githubUsername = githubUsername
      .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
      .replace(/^@/, '')
      .replace(/\/$/, '')
      .trim();

    // If client did not provide pre-fetched githubData, fetch it from GitHub
    if (!githubData || typeof githubData !== 'object') {
      const userRes = await fetch(`https://api.github.com/users/${githubUsername}`, {
        headers: getGithubHeaders()
      });

      if (!userRes.ok) {
        const errJson = await userRes.json().catch(() => ({}));
        if (userRes.status === 404) {
          return res.status(404).json({ error: `GitHub account "@${githubUsername}" not found` });
        }
        const isRateLimit = userRes.status === 403 || userRes.status === 429;
        return res.status(userRes.status).json({
          error: isRateLimit
            ? (errJson.message || 'GitHub API rate limit exceeded on server. Please configure GITHUB_TOKEN or retry.')
            : (errJson.message || 'Failed to fetch GitHub profile info'),
          rateLimited: isRateLimit
        });
      }

      githubData = await userRes.json();
    }

    // If client did not provide pre-fetched repos, fetch them from GitHub
    if (!Array.isArray(repos)) {
      const reposRes = await fetch(`https://api.github.com/users/${githubUsername}/repos?sort=updated&per_page=15`, {
        headers: getGithubHeaders()
      });

      if (reposRes.ok) {
        repos = await reposRes.json();
      } else {
        repos = [];
      }
    }

    let detectedLanguages = [];
    if (Array.isArray(repos)) {
      const langs = repos.map(r => r.language).filter(Boolean);
      detectedLanguages = [...new Set(langs)];

      // Cache repos in Redis
      try {
        if (redisClient.isOpen && repos.length > 0) {
          await redisClient.setEx(`github-repos:${githubUsername}`, 600, JSON.stringify(repos));
        }
      } catch (cacheErr) {
        console.warn('Redis write error:', cacheErr.message);
      }
    }

    // Prepare updated fields
    const githubLinkTag = `github:${githubUsername}`;
    
    // Merge social links
    let socialLinks = existingProfile?.social_links || '';
    if (!socialLinks.toLowerCase().includes(`github:`)) {
      socialLinks = socialLinks ? `${socialLinks}, ${githubLinkTag}` : githubLinkTag;
    } else {
      socialLinks = socialLinks.replace(/github:[a-zA-Z0-9_-]+/i, githubLinkTag);
    }

    // Merge skills
    let existingSkillsArr = existingProfile?.skills
      ? existingProfile.skills.split(',').map(s => s.trim()).filter(Boolean)
      : [];
    let mergedSkillsArr = [...new Set([...existingSkillsArr, ...detectedLanguages])];
    let skillsStr = mergedSkillsArr.join(', ');

    // Merge bio
    let newBio = existingProfile?.bio || githubData.bio || `Developer building projects on GitHub (@${githubUsername})`;

    let updatedProfile;
    if (existingProfile) {
      const updateRes = await pool.query(
        `UPDATE profiles 
         SET bio = $1, skills = $2, social_links = $3
         WHERE user_id = $4
         RETURNING *`,
        [newBio, skillsStr, socialLinks, req.userId]
      );
      updatedProfile = updateRes.rows[0];
    } else {
      // Create profile if doesn't exist
      const desiredUsername = (username && username.trim()) ? username.trim() : githubUsername;
      const insertRes = await pool.query(
        `INSERT INTO profiles (user_id, username, bio, skills, social_links)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [req.userId, desiredUsername, newBio, skillsStr, socialLinks]
      );
      updatedProfile = insertRes.rows[0];
    }

    return res.json({
      message: 'GitHub profile & repositories synced successfully!',
      profile: updatedProfile,
      githubData: {
        username: githubUsername,
        name: githubData.name,
        avatar_url: githubData.avatar_url || `https://github.com/${githubUsername}.png`,
        bio: githubData.bio,
        public_repos: githubData.public_repos,
        followers: githubData.followers,
        html_url: githubData.html_url
      },
      repos
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to sync GitHub profile' });
  }
});

export default router;