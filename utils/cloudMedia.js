const crypto = require('node:crypto');
const fs = require('node:fs');

function isCloudinaryConfigured() {
  return !!(
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  );
}

function isSupabaseConfigured() {
  return !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);
}

async function uploadToCloudinary(file) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = 'bondly';
  const signature = crypto
    .createHash('sha1')
    .update(`folder=${folder}&timestamp=${timestamp}${apiSecret}`)
    .digest('hex');

  const buffer = fs.readFileSync(file.path);
  const blob = new Blob([buffer], { type: file.mimetype });
  const form = new FormData();
  form.append('file', blob, file.originalname || file.filename);
  form.append('api_key', apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('signature', signature);

  const resourceType =
    file.mimetype.startsWith('video/') || file.mimetype.startsWith('audio/')
      ? 'video'
      : file.mimetype.startsWith('image/')
      ? 'image'
      : 'raw';
  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`, {
    method: 'POST',
    body: form
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'Cloudinary upload failed');
  }
  return data.secure_url;
}

async function uploadToSupabase(file) {
  const supabaseUrl = process.env.SUPABASE_URL.replace(/\/+$/, '');
  const serviceKey = process.env.SUPABASE_SERVICE_KEY;
  const bucket = process.env.SUPABASE_BUCKET || 'bondly-media';

  const buffer = fs.readFileSync(file.path);
  const objectPath = `uploads/${file.filename}`;
  const res = await fetch(`${supabaseUrl}/storage/v1/object/${bucket}/${objectPath}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${serviceKey}`,
      apikey: serviceKey,
      'Content-Type': file.mimetype,
      'x-upsert': 'true'
    },
    body: buffer
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Supabase Storage upload failed');
  }
  return `${supabaseUrl}/storage/v1/object/public/${bucket}/${objectPath}`;
}

async function uploadMediaFile(file) {
  if (!file) return { url: '', mediaType: '' };
  const mediaType = file.mimetype.startsWith('video/')
    ? 'video'
    : file.mimetype.startsWith('audio/')
    ? 'audio'
    : file.mimetype.startsWith('image/')
    ? 'image'
    : 'file';

  if (mediaType === 'file' && isSupabaseConfigured()) {
    try {
      const url = await uploadToSupabase(file);
      fs.unlink(file.path, () => {});
      return { url, mediaType };
    } catch (err) {
      console.warn('[CloudMedia] Supabase failed for file, falling back:', err.message);
    }
  }

  if (isCloudinaryConfigured()) {
    try {
      const url = await uploadToCloudinary(file);
      if (mediaType === 'file') {
        const probe = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(3000) }).catch(() => null);
        if (!probe || !probe.ok) {
          throw new Error(`Cloudinary file delivery blocked (${probe?.status || 'network'})`);
        }
      }
      fs.unlink(file.path, () => {});
      return { url, mediaType };
    } catch (err) {
      console.warn('[CloudMedia] Cloudinary failed, falling back:', err.message);
    }
  }

  if (isSupabaseConfigured()) {
    try {
      const url = await uploadToSupabase(file);
      fs.unlink(file.path, () => {});
      return { url, mediaType };
    } catch (err) {
      console.warn('[CloudMedia] Supabase failed, falling back to local uploads:', err.message);
    }
  }

  return { url: `/uploads/${file.filename}`, mediaType };
}

module.exports = {
  uploadMediaFile,
  isCloudinaryConfigured,
  isSupabaseConfigured
};
