import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createPublicKey } from 'crypto';
import pool from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { createOAuthState, verifyOAuthState } from '../lib/oauthState.js';
import { isProduction } from '../lib/envCheck.js';

const router = express.Router();
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function getOAuthConfig(provider) {
  const backendUrl = (process.env.BACKEND_URL || '').trim().replace(/\/+$/, '');
  const frontendUrl = (process.env.FRONTEND_URL || '').split(',')[0].trim();
  const clientIds = {
    google: process.env.GOOGLE_CLIENT_ID,
    apple: process.env.APPLE_CLIENT_ID,
    github: process.env.GITHUB_CLIENT_ID,
  };
  const clientSecrets = {
    google: process.env.GOOGLE_CLIENT_SECRET,
    apple: process.env.APPLE_CLIENT_SECRET,
    github: process.env.GITHUB_CLIENT_SECRET,
  };

  if (
    !clientIds[provider] ||
    !clientSecrets[provider] ||
    !backendUrl ||
    !frontendUrl
  ) {
    return null;
  }

  return {
    clientId: clientIds[provider],
    clientSecret: clientSecrets[provider],
    backendUrl,
    frontendUrl,
  };
}

function oauthRedirectUri(config, provider) {
  return `${config.backendUrl}/api/auth/oauth/${provider}/callback`;
}

async function exchangeGoogleCode(code, config) {
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: oauthRedirectUri(config, 'google'),
      grant_type: 'authorization_code',
    }),
  });
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || 'Google OAuth exchange failed');
  }

  const profileResponse = await fetch(
    'https://openidconnect.googleapis.com/v1/userinfo',
    {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    },
  );
  const profile = await profileResponse.json();
  if (!profileResponse.ok || !profile.sub || !profile.email) {
    throw new Error('Unable to load the Google profile');
  }

  return {
    providerId: profile.sub,
    email: profile.email,
    name: profile.name || profile.email.split('@')[0],
  };
}

async function exchangeGitHubCode(code, config) {
  const tokenResponse = await fetch(
    'https://github.com/login/oauth/access_token',
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: oauthRedirectUri(config, 'github'),
      }),
    },
  );
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || 'GitHub OAuth exchange failed');
  }

  const profileResponse = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Loom',
    },
  });
  const profile = await profileResponse.json();
  if (!profileResponse.ok || !profile.id) {
    throw new Error('Unable to load the GitHub profile');
  }

  let email = profile.email;
  if (!email) {
    const emailResponse = await fetch(
      'https://api.github.com/user/emails',
      {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Loom',
        },
      },
    );
    const emails = await emailResponse.json();
    const primaryEmail = Array.isArray(emails)
      ? emails.find((item) => item.primary && item.verified)
      : null;
    email = primaryEmail?.email;
  }
  if (!email) {
    throw new Error('A verified GitHub email address is required');
  }

  return {
    providerId: String(profile.id),
    email,
    name: profile.name || profile.login || email.split('@')[0],
  };
}

async function exchangeAppleCode(code, config) {
  const tokenResponse = await fetch('https://appleid.apple.com/auth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: oauthRedirectUri(config, 'apple'),
      grant_type: 'authorization_code',
    }),
  });
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData.id_token) {
    throw new Error(tokenData.error_description || 'Apple OAuth exchange failed');
  }

  const header = jwt.decode(tokenData.id_token, { complete: true })?.header;
  if (!header?.kid) {
    throw new Error('Invalid Apple identity token');
  }

  const jwksResponse = await fetch(
    'https://appleid.apple.com/auth/oauth2/v2/keys',
  );
  const jwks = await jwksResponse.json();
  const key = Array.isArray(jwks.keys)
    ? jwks.keys.find((item) => item.kid === header.kid)
    : null;
  if (!jwksResponse.ok || !key) {
    throw new Error('Unable to verify the Apple identity token');
  }

  const publicKey = createPublicKey({ key, format: 'jwk' });
  const profile = jwt.verify(tokenData.id_token, publicKey, {
    algorithms: ['RS256'],
    issuer: 'https://appleid.apple.com',
    audience: config.clientId,
  });
  if (!profile.sub || !profile.email) {
    throw new Error('Unable to load the Apple profile');
  }

  return {
    providerId: profile.sub,
    email: profile.email,
    name: profile.email.split('@')[0],
  };
}

async function findOrCreateOAuthUser(provider, profile) {
  const normalizedEmail = profile.email.trim().toLowerCase();
  const [providerRows] = await pool.query(
    'SELECT id, name, email FROM users WHERE provider = ? AND provider_id = ?',
    [provider, profile.providerId],
  );
  if (providerRows.length > 0) return providerRows[0];

  const [emailRows] = await pool.query(
    'SELECT id, name, email FROM users WHERE email = ?',
    [normalizedEmail],
  );
  if (emailRows.length > 0) {
    await pool.query(
      'UPDATE users SET provider = ?, provider_id = ? WHERE id = ?',
      [provider, profile.providerId, emailRows[0].id],
    );
    return emailRows[0];
  }

  const name = profile.name?.trim() || normalizedEmail.split('@')[0];
  const [result] = await pool.query(
    `INSERT INTO users
       (name, email, password_hash, provider, provider_id)
     VALUES (?, ?, NULL, ?, ?)`,
    [name, normalizedEmail, provider, profile.providerId],
  );
  return { id: result.insertId, name, email: normalizedEmail };
}

// GET /api/auth/oauth/:provider
router.get('/oauth/:provider', (req, res) => {
  const provider = req.params.provider;
  if (!['google', 'apple', 'github'].includes(provider)) {
    return res.status(400).json({ error: 'Unsupported OAuth provider' });
  }

  const config = getOAuthConfig(provider);
  if (!config) {
    return res.status(501).json({
      error: `${provider} OAuth is not configured`,
      details: 'Add the provider client credentials and callback URLs to .env',
    });
  }

  const redirectUri = oauthRedirectUri(config, provider);
  const state = createOAuthState(provider);
  let authorizationUrl;
  if (provider === 'google') {
    authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorizationUrl.searchParams.set('client_id', config.clientId);
    authorizationUrl.searchParams.set('redirect_uri', redirectUri);
    authorizationUrl.searchParams.set('response_type', 'code');
    authorizationUrl.searchParams.set(
      'scope',
      'openid email profile',
    );
    authorizationUrl.searchParams.set('access_type', 'offline');
    authorizationUrl.searchParams.set('state', state);
  } else if (provider === 'apple') {
    authorizationUrl = new URL('https://appleid.apple.com/auth/authorize');
    authorizationUrl.searchParams.set('client_id', config.clientId);
    authorizationUrl.searchParams.set('redirect_uri', redirectUri);
    authorizationUrl.searchParams.set('response_type', 'code');
    authorizationUrl.searchParams.set('scope', 'name email');
    authorizationUrl.searchParams.set('response_mode', 'form_post');
    authorizationUrl.searchParams.set('state', state);
  } else {
    authorizationUrl = new URL(
      'https://github.com/login/oauth/authorize',
    );
    authorizationUrl.searchParams.set('client_id', config.clientId);
    authorizationUrl.searchParams.set('redirect_uri', redirectUri);
    authorizationUrl.searchParams.set('scope', 'user:email');
    authorizationUrl.searchParams.set('state', state);
  }

  if (req.query.mode === 'json') {
    return res.json({ url: authorizationUrl.toString() });
  }

  res.redirect(authorizationUrl.toString());
});

async function handleOAuthCallback(req, res) {
  const provider = req.params.provider;
  if (!['google', 'apple', 'github'].includes(provider)) {
    return res.status(400).json({ error: 'Unsupported OAuth provider' });
  }

  const config = getOAuthConfig(provider);
  if (!config) {
    return res.status(501).json({
      error: `${provider} OAuth is not configured`,
      details: 'Add the provider client credentials and callback URLs to .env',
    });
  }

  try {
    const code = req.query.code || req.body?.code;
    const stateParam = req.query.state || req.body?.state;
    if (!code) {
      return res.status(400).json({ error: 'OAuth code is required' });
    }
    if (!verifyOAuthState(stateParam, provider)) {
      return res.status(400).json({
        error: 'OAuth session expired or invalid. Please try signing in again.',
      });
    }

    let profile;
    if (provider === 'google') {
      profile = await exchangeGoogleCode(code, config);
    } else if (provider === 'github') {
      profile = await exchangeGitHubCode(code, config);
    } else {
      profile = await exchangeAppleCode(code, config);
      if (req.body?.user) {
        try {
          const appleUser = JSON.parse(req.body.user);
          const fullName = [
            appleUser.name?.firstName,
            appleUser.name?.lastName,
          ]
            .filter(Boolean)
            .join(' ');
          if (fullName) profile.name = fullName;
        } catch {
          // Apple may omit or malformed user details; the verified email remains usable.
        }
      }
    }

    const user = await findOrCreateOAuthUser(provider, profile);
    const token = signToken(user);
    const frontendUrl = new URL(config.frontendUrl);
    frontendUrl.searchParams.set('token', token);
    res.redirect(frontendUrl.toString());
  } catch (error) {
    console.error(`${provider} OAuth callback error:`, error);
    res.status(502).json({
      error: `${provider} OAuth authentication failed`,
      ...(isProduction() ? {} : { details: error.message }),
    });
  }
}

router.get('/oauth/:provider/callback', handleOAuthCallback);
router.post(
  '/oauth/:provider/callback',
  express.urlencoded({ extended: false }),
  handleOAuthCallback,
);

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name?.trim() || !email?.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required' });
    }
    if (name.trim().length > 120) {
      return res.status(400).json({ error: 'Name must be at most 120 characters' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    if (password.length > 128) {
      return res.status(400).json({ error: 'Password must be at most 128 characters' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail.length > 190 || !EMAIL_PATTERN.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }
    const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [normalizedEmail]);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
      [name.trim(), normalizedEmail, passwordHash]
    );

    const user = { id: result.insertId, name: name.trim(), email: normalizedEmail };
    const token = signToken(user);

    res.status(201).json({ token, user });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Failed to create account' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email?.trim() || typeof password !== 'string' || !password || password.length > 128) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const [rows] = await pool.query(
      'SELECT id, name, email, password_hash FROM users WHERE email = ?',
      [normalizedEmail]
    );

    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const dbUser = rows[0];
    if (!dbUser.password_hash) {
      return res.status(401).json({
        error: 'This account uses OAuth. Sign in with its provider.',
      });
    }
    const isMatch = await bcrypt.compare(password, dbUser.password_hash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = { id: dbUser.id, name: dbUser.name, email: dbUser.email };
    const token = signToken(user);

    res.json({ token, user });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Failed to sign in' });
  }
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, name, email, created_at FROM users WHERE id = ?',
      [req.user.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json({ user: rows[0] });
  } catch (err) {
    console.error('Get profile error:', err);
    res.status(500).json({ error: 'Failed to load profile' });
  }
});

// PATCH /api/auth/me
router.patch('/me', requireAuth, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name?.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }

    await pool.query('UPDATE users SET name = ? WHERE id = ?', [name.trim(), req.user.id]);
    const [rows] = await pool.query(
      'SELECT id, name, email, created_at FROM users WHERE id = ?',
      [req.user.id]
    );
    res.json({ user: rows[0] });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// DELETE /api/auth/me (Triggered by the guarded Delete Account modal)
router.delete('/me', requireAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM users WHERE id = ?', [req.user.id]);
    res.json({ success: true, message: 'Account and saved boards deleted' });
  } catch (err) {
    console.error('Delete account error:', err);
    res.status(500).json({ error: 'Failed to delete account' });
  }
});

export default router;