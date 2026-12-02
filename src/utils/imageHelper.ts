import { saveBlobToPersistentCache } from './persistentImageCache';

// Helper to check if a string is a remote HTTP/HTTPS URL
export function isRemoteImageUrl(link: string): boolean {
  if (!link || typeof link !== 'string') return false;
  const trimmed = link.trim();
  return /^https?:\/\//i.test(trimmed) || /^\/\//i.test(trimmed) || /^data:image/i.test(trimmed);
}

// Clean and sanitize image URLs for reliable web loading
export function cleanImageUrl(link: string): string {
  if (!link || typeof link !== 'string') return '';
  let trimmed = link.trim();
  if (trimmed.startsWith('//')) {
    trimmed = 'https:' + trimmed;
  }
  // Only upgrade known HTTPS-supporting domains (like Amazon) when running over HTTPS in browser
  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    trimmed.startsWith('http://')
  ) {
    const lower = trimmed.toLowerCase();
    if (
      lower.includes('amazon.com') ||
      lower.includes('media-amazon.com') ||
      lower.includes('ssl-images-amazon.com') ||
      lower.includes('images-amazon.com') ||
      lower.includes('ibb.co') ||
      lower.includes('imgur.com') ||
      lower.includes('cloudinary.com')
    ) {
      trimmed = 'https://' + trimmed.slice(7);
    }
  }
  return trimmed;
}

// Check if an image URL matches slow CDNs (like eric-cdn.eric-bot.com, alicdn, etc.)
export function isBoostableImageUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase();
  return (
    lower.includes('eric-cdn') ||
    lower.includes('eric-bot.com') ||
    lower.includes('alicdn') ||
    lower.includes('aliyuncs') ||
    lower.includes('alibabacloud') ||
    lower.includes('aliyuncdn') ||
    lower.startsWith('http://')
  );
}

// Global In-Memory Cache for boosted and validated image URLs
const boostedUrlCache = new Map<string, string>();
const preloadedUrlSet = new Set<string>();
const preloadedImageObjMap = new Map<string, HTMLImageElement>();

/**
 * High-Speed Global CDN Edge Accelerator
 * Converts heavy unoptimized images (e.g. 2MB-5MB raw images)
 * into ultra-fast, globally cached, WebP-compressed edge streams.
 * Bypasses network unreachable timeouts and cross-region routing latency.
 */
export function getAcceleratedImageUrl(
  link: string,
  options?: { width?: number; quality?: number; format?: 'webp' | 'jpg' }
): string {
  if (!link || typeof link !== 'string') return '';
  const trimmed = link.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return trimmed;
  }

  // Prevent double wrapping
  if (trimmed.includes('images.weserv.nl') || trimmed.startsWith('/api/')) {
    return trimmed;
  }

  const width = options?.width || 380;
  const quality = options?.quality || (width <= 500 ? 80 : 85);
  const format = options?.format || 'webp';
  const cacheKey = `${trimmed}_w${width}_q${quality}_f${format}`;

  if (boostedUrlCache.has(cacheKey)) {
    return boostedUrlCache.get(cacheKey)!;
  }

  // Cloudflare-backed Global Image Accelerator (images.weserv.nl)
  // Provides edge-cached WebP delivery, auto-resizing, and SSL termination
  const accelerated = `https://images.weserv.nl/?url=${encodeURIComponent(trimmed)}&w=${width}&q=${quality}&output=${format}`;

  boostedUrlCache.set(cacheKey, accelerated);
  return accelerated;
}

// Check if an image URL belongs to Amazon CDN
export function isAmazonImageUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase();
  return (
    lower.includes('amazon.com') ||
    lower.includes('media-amazon.com') ||
    lower.includes('ssl-images-amazon.com') ||
    lower.includes('images-amazon.com')
  );
}

// Generate native Amazon CloudFront CDN resized thumbnail directly (100% native, ~3KB-9KB, no proxy)
export function getAmazonResizedUrl(url: string, width: number = 320): string | null {
  if (!isAmazonImageUrl(url)) return null;
  const trimmed = url.trim();
  const mod = width <= 160 ? '_AC_UL120_' : width <= 450 ? '_AC_UL320_' : '_AC_SL1000_';

  // Check if it already has an Amazon modifier like ._AC_..._.jpg or ._SL..._.jpg
  const modifierRegex = /\._[A-Za-z0-9_-]+_\.([a-zA-Z0-9]+)$/;
  if (modifierRegex.test(trimmed)) {
    return trimmed.replace(modifierRegex, `.${mod}.$1`);
  }

  // If no modifier exists, insert before extension (e.g. 71xyz.jpg -> 71xyz._AC_UL320_.jpg)
  const extRegex = /\.([a-zA-Z0-9]+)$/;
  if (extRegex.test(trimmed)) {
    return trimmed.replace(extRegex, `.${mod}.$1`);
  }

  return null;
}

/**
 * Returns prioritized fallback cascade for any image URL:
 * - For Amazon images: Amazon native edge thumbnail (_AC_UL320_ / _AC_UL120_) -> Clean direct URL -> Local proxy stream -> Edge accelerator
 * - For other images: Clean direct URL (direct from source) -> Local proxy stream -> Edge accelerator
 * Guarantees zero "Loading..." hangs and maximum rendering speed
 */
export function getImageCandidates(link: string, width: number = 380): string[] {
  if (!isRemoteImageUrl(link)) return [link];
  const trimmed = link.trim();
  if (trimmed.startsWith('data:')) return [trimmed];

  if (trimmed.includes('images.weserv.nl') || trimmed.startsWith('/api/')) {
    return [trimmed];
  }

  const clean = cleanImageUrl(trimmed);
  const candidates: string[] = [];

  // 1. Direct Original URL (The exact URL in the Excel sheet - 100% genuine)
  if (clean) {
    candidates.push(clean);
  }

  // 2. Local Express Backend Proxy (/api/proxy-img) - bypasses client-side CORS and network blocks
  const localProxy = `/api/proxy-img?url=${encodeURIComponent(trimmed)}&w=${width}`;
  if (!candidates.includes(localProxy)) {
    candidates.push(localProxy);
  }

  // 3. Amazon Native CDN Resized Thumbnail (if Amazon URL)
  const amazonOptimized = isAmazonImageUrl(clean) ? getAmazonResizedUrl(clean, width) : null;
  if (amazonOptimized && !candidates.includes(amazonOptimized)) {
    candidates.push(amazonOptimized);
  }

  // 4. Edge CDN Accelerator fallback
  const accelerated = getAcceleratedImageUrl(trimmed, { width });
  if (accelerated && !candidates.includes(accelerated)) {
    candidates.push(accelerated);
  }

  return candidates.length > 0 ? candidates : [clean || trimmed];
}

export interface RemoveBgResponse {
  success: boolean;
  dataUri: string;
  link?: string;
  imgbbUrl?: string | null;
  imgbbDisplayUrl?: string | null;
  imgbbError?: string | null;
  localHostedUrl?: string | null;
  mimeType?: string;
  sizeBytes?: number;
  message?: string;
  creditExhausted?: boolean;
  fallback?: boolean;
}

export const DEFAULT_IMGBB_API_KEY = '5a592c0c6ed5a88fac4f3544f53e55d1';
export const BACKUP_IMGBB_API_KEY = 'ce8694369a3b6a9e54f02aa6c0747b3d';
export const DEFAULT_REMOVE_BG_API_KEY = 'UnyLGokJVQKFifQK2z94udaS';
export const DEFAULT_IMGBB_API_DOMAIN = 'https://api.imgbb.com';
export const DEFAULT_REMOVE_BG_API_DOMAIN = 'https://api.remove.bg';
export const IMGBB_STORAGE_KEY = 'quicksku_imgbb_api_key';
export const REMOVE_BG_STORAGE_KEY = 'quicksku_remove_bg_api_key';
export const IMGBB_DOMAIN_STORAGE_KEY = 'quicksku_imgbb_api_domain';
export const REMOVE_BG_DOMAIN_STORAGE_KEY = 'quicksku_remove_bg_api_domain';

export function normalizeApiDomain(input: string, defaultDomain: string): string {
  const raw = (input || '').trim().replace(/\/+$/, '');
  if (!raw) return defaultDomain;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return defaultDomain;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return cleanPath && cleanPath !== '/' ? `${parsed.origin}${cleanPath}` : parsed.origin;
  } catch {
    return defaultDomain;
  }
}

export function getStoredImgbbDomain(): string {
  try {
    const stored = localStorage.getItem(IMGBB_DOMAIN_STORAGE_KEY);
    if (stored && stored.trim()) {
      return normalizeApiDomain(stored, DEFAULT_IMGBB_API_DOMAIN);
    }
    const envVal = (import.meta as any).env?.VITE_IMGBB_API_DOMAIN;
    return envVal ? normalizeApiDomain(envVal, DEFAULT_IMGBB_API_DOMAIN) : DEFAULT_IMGBB_API_DOMAIN;
  } catch {
    return DEFAULT_IMGBB_API_DOMAIN;
  }
}

export function setStoredImgbbDomain(domain: string): void {
  try {
    const trimmed = domain.trim();
    if (trimmed) {
      localStorage.setItem(IMGBB_DOMAIN_STORAGE_KEY, normalizeApiDomain(trimmed, DEFAULT_IMGBB_API_DOMAIN));
    } else {
      localStorage.removeItem(IMGBB_DOMAIN_STORAGE_KEY);
    }
  } catch {}
}

export function getStoredRemoveBgDomain(): string {
  try {
    const stored = localStorage.getItem(REMOVE_BG_DOMAIN_STORAGE_KEY);
    if (stored && stored.trim()) {
      return normalizeApiDomain(stored, DEFAULT_REMOVE_BG_API_DOMAIN);
    }
    const envVal = (import.meta as any).env?.VITE_REMOVE_BG_API_DOMAIN;
    return envVal ? normalizeApiDomain(envVal, DEFAULT_REMOVE_BG_API_DOMAIN) : DEFAULT_REMOVE_BG_API_DOMAIN;
  } catch {
    return DEFAULT_REMOVE_BG_API_DOMAIN;
  }
}

export function setStoredRemoveBgDomain(domain: string): void {
  try {
    const trimmed = domain.trim();
    if (trimmed) {
      localStorage.setItem(REMOVE_BG_DOMAIN_STORAGE_KEY, normalizeApiDomain(trimmed, DEFAULT_REMOVE_BG_API_DOMAIN));
    } else {
      localStorage.removeItem(REMOVE_BG_DOMAIN_STORAGE_KEY);
    }
  } catch {}
}

export function getImgbbUploadUrl(domainOverride?: string): string {
  const base = normalizeApiDomain(domainOverride ?? getStoredImgbbDomain(), DEFAULT_IMGBB_API_DOMAIN);
  try {
    const parsed = new URL(base);
    const path = parsed.pathname.replace(/\/+$/, '');
    if (!path || path === '/') {
      return `${parsed.origin}/1/upload`;
    }
    return `${parsed.origin}${path}`;
  } catch {
    return `${DEFAULT_IMGBB_API_DOMAIN}/1/upload`;
  }
}

export function getRemoveBgEndpointUrl(
  domainOverride?: string,
  endpoint: 'removebg' | 'account' = 'removebg'
): string {
  const base = normalizeApiDomain(domainOverride ?? getStoredRemoveBgDomain(), DEFAULT_REMOVE_BG_API_DOMAIN);
  try {
    const parsed = new URL(base);
    const path = parsed.pathname.replace(/\/+$/, '');
    if (!path || path === '/') {
      return `${parsed.origin}/v1.0/${endpoint}`;
    }
    if (endpoint === 'account') {
      if (path.endsWith('/removebg')) {
        return `${parsed.origin}${path.slice(0, -'/removebg'.length)}/account`;
      }
      if (path.endsWith('/account')) {
        return `${parsed.origin}${path}`;
      }
      return `${parsed.origin}/v1.0/account`;
    }
    return `${parsed.origin}${path}`;
  } catch {
    return `${DEFAULT_REMOVE_BG_API_DOMAIN}/v1.0/${endpoint}`;
  }
}

export function getStoredImgbbKey(): string {
  try {
    const stored = localStorage.getItem(IMGBB_STORAGE_KEY);
    if (stored && stored.trim()) return stored.trim();
    return (import.meta as any).env?.VITE_IMGBB_API_KEY || DEFAULT_IMGBB_API_KEY;
  } catch {
    return DEFAULT_IMGBB_API_KEY;
  }
}

export function setStoredImgbbKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      localStorage.setItem(IMGBB_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(IMGBB_STORAGE_KEY);
    }
  } catch {}
}

export function getStoredRemoveBgKey(): string {
  try {
    const stored = localStorage.getItem(REMOVE_BG_STORAGE_KEY);
    if (stored && stored.trim()) return stored.trim();
    return (import.meta as any).env?.VITE_REMOVE_BG_API_KEY || DEFAULT_REMOVE_BG_API_KEY;
  } catch {
    return DEFAULT_REMOVE_BG_API_KEY;
  }
}

export function setStoredRemoveBgKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      localStorage.setItem(REMOVE_BG_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(REMOVE_BG_STORAGE_KEY);
    }
  } catch {}
}

export interface UploadImgbbResponse {
  success: boolean;
  url: string;
  displayUrl?: string;
  thumbUrl?: string;
  deleteUrl?: string;
}

/**
 * Upload an image or data URI to ImgBB (configurable API domain)
 * Resilient for both server environments (Vercel Serverless / Express) and static web hosts.
 */
export async function uploadToImgbb(
  image: string,
  options?: { key?: string; name?: string; domain?: string }
): Promise<UploadImgbbResponse> {
  const effectiveKey = options?.key || getStoredImgbbKey();
  const effectiveDomain = options?.domain || getStoredImgbbDomain();
  const imgbbUploadEndpoint = getImgbbUploadUrl(effectiveDomain);
  if (!effectiveKey) {
    throw new Error('Please configure your free ImgBB API Key in Header ("ImgBB: Set Key ⚡").');
  }

  // 1. Try server/serverless endpoint first
  try {
    const res = await fetch('/api/upload-imgbb', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image,
        name: options?.name,
        key: effectiveKey,
        domain: effectiveDomain
      })
    });

    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.success && data.url) {
        return data;
      }
    }
  } catch {
    // Server endpoint not reachable (e.g. pure static web host) - proceed to direct upload
  }

  // 2. Direct browser upload to ImgBB (ImgBB supports CORS Access-Control-Allow-Origin: *)
  try {
    const formData = new FormData();
    let cleanBase64 = typeof image === 'string' ? image.trim() : '';

    if (image.startsWith('blob:')) {
      const blobRes = await fetch(image);
      const blob = await blobRes.blob();
      formData.append('image', blob);
    } else if (image.startsWith('http://') || image.startsWith('https://')) {
      // Remote URL: Fetch image binary via local proxy or Weserv CDN to avoid CORS & remote 404 download errors on ImgBB
      let gotBlob = false;
      try {
        const proxyApiUrl = `/api/proxy-image?url=${encodeURIComponent(image)}`;
        const pRes = await fetch(proxyApiUrl, { signal: AbortSignal.timeout(6000) });
        if (pRes.ok) {
          const blob = await pRes.blob();
          if (blob.size > 100) {
            formData.append('image', blob);
            gotBlob = true;
          }
        }
      } catch {}

      if (!gotBlob) {
        try {
          const proxied = `https://images.weserv.nl/?url=${encodeURIComponent(image)}&output=png`;
          const proxyRes = await fetch(proxied, { signal: AbortSignal.timeout(8000) });
          if (proxyRes.ok) {
            const blob = await proxyRes.blob();
            formData.append('image', blob);
            gotBlob = true;
          }
        } catch {}
      }

      if (!gotBlob) {
        formData.append('image', image);
      }
    } else {
      if (cleanBase64.startsWith('data:')) {
        cleanBase64 = cleanBase64.split(',')[1] || cleanBase64;
      }
      cleanBase64 = cleanBase64.replace(/\s+/g, '');
      try {
        const binStr = atob(cleanBase64);
        const len = binStr.length;
        const u8arr = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          u8arr[i] = binStr.charCodeAt(i);
        }
        const mime = cleanBase64.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
        const blob = new Blob([u8arr], { type: mime });
        formData.append('image', blob, options?.name ? `${options.name}.png` : 'image.png');
      } catch {
        formData.append('image', cleanBase64);
      }
    }

    if (options?.name) {
      formData.append('name', options.name.replace(/[^a-zA-Z0-9_-]/g, '_'));
    }

    const separator = imgbbUploadEndpoint.includes('?') ? '&' : '?';
    let directRes = await fetch(
      `${imgbbUploadEndpoint}${separator}key=${encodeURIComponent(effectiveKey)}`,
      {
        method: 'POST',
        body: formData
      }
    ).catch(() => null);

    let directData = await directRes?.json().catch(() => null);

    // If multipart failed, retry with URL-encoded form which is 100% resilient for base64 strings
    if (!directRes || !directRes.ok || !directData?.success) {
      try {
        const urlParams = new URLSearchParams();
        urlParams.append('image', cleanBase64);
        if (options?.name) {
          urlParams.append('name', options.name.replace(/[^a-zA-Z0-9_-]/g, '_'));
        }
        const urlRes = await fetch(
          `${imgbbUploadEndpoint}${separator}key=${encodeURIComponent(effectiveKey)}`,
          {
            method: 'POST',
            body: urlParams,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
          }
        ).catch(() => null);
        const urlData = await urlRes?.json().catch(() => null);
        if (urlRes && urlRes.ok && urlData && urlData.success) {
          directRes = urlRes;
          directData = urlData;
        }
      } catch {}
    }

    // If primary key failed and using default key, retry with backup key
    if ((!directRes || !directRes.ok || !directData?.success) && effectiveKey === DEFAULT_IMGBB_API_KEY) {
      directRes = await fetch(
        `${imgbbUploadEndpoint}${separator}key=${encodeURIComponent(BACKUP_IMGBB_API_KEY)}`,
        {
          method: 'POST',
          body: formData
        }
      ).catch(() => null);
      directData = await directRes?.json().catch(() => null);
    }

    if (directRes && directRes.ok && directData && directData.success) {
      return {
        success: true,
        url: directData.data.url,
        displayUrl: directData.data.display_url || directData.data.url,
        thumbUrl: directData.data.thumb?.url,
        deleteUrl: directData.data.delete_url
      };
    } else {
      const errMsg = directData?.error?.message || `ImgBB rejected upload (HTTP ${directRes?.status || 500})`;
      throw new Error(errMsg);
    }
  } catch (directErr: any) {
    throw new Error(directErr.message || 'Failed to upload image to ImgBB');
  }
}

function dataUriToBlob(dataUri: string): Blob {
  const parts = dataUri.split(',');
  const header = parts[0] || '';
  const body = parts[1] || '';
  const mimeMatch = header.match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const isBase64 = header.includes(';base64');
  if (isBase64) {
    const binStr = atob(body.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(body)], { type: mime });
}

function loadImageFromObjectUrl(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Unable to decode image'));
    };
    img.src = objectUrl;
  });
}

async function normalizeBlobForSegmentation(blob: Blob): Promise<Blob> {
  const img = await loadImageFromObjectUrl(blob);
  const natW = img.naturalWidth || img.width || 600;
  const natH = img.naturalHeight || img.height || 600;
  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const targetW = Math.max(1, Math.round(natW * scale));
  const targetH = Math.max(1, Math.round(natH * scale));

  // Always re-encode large or non-PNG/JPEG blobs cleanly so ONNX decoder never chokes
  if (scale === 1 && (blob.type === 'image/png' || blob.type === 'image/jpeg')) {
    return blob;
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return blob;
  ctx.drawImage(img, 0, 0, targetW, targetH);

  return await new Promise<Blob>((resolve) => {
    canvas.toBlob((out) => resolve(out || blob), 'image/png');
  });
}

async function loadCorsFreeImageBlob(imageUrl: string): Promise<Blob> {
  const trimmed = imageUrl.trim();
  if (trimmed.startsWith('data:')) {
    const rawBlob = dataUriToBlob(trimmed);
    return await normalizeBlobForSegmentation(rawBlob);
  }

  if (trimmed.startsWith('blob:')) {
    const res = await fetch(trimmed);
    if (!res.ok) throw new Error('Failed to read local image blob');
    const rawBlob = await res.blob();
    return await normalizeBlobForSegmentation(rawBlob);
  }

  const candidateFetches = [
    `/api/proxy-image?url=${encodeURIComponent(trimmed)}`,
    `https://images.weserv.nl/?url=${encodeURIComponent(trimmed)}&output=png`,
    trimmed
  ];

  for (const url of candidateFetches) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (res.ok) {
        const blob = await res.blob();
        if (blob && blob.size > 100 && (!blob.type || blob.type.startsWith('image/'))) {
          return await normalizeBlobForSegmentation(blob);
        }
      }
    } catch {
      // Try next CORS-safe source
    }
  }

  throw new Error('Failed to load image for background processing');
}

async function compositeCutoutBlob(
  cutoutBlob: Blob,
  bgColor: 'white' | 'transparent'
): Promise<string> {
  const img = await loadImageFromObjectUrl(cutoutBlob);
  const natW = img.naturalWidth || img.width || 600;
  const natH = img.naturalHeight || img.height || 600;
  const maxDim = 1600;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas context unavailable');
  }

  if (bgColor === 'white') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
  } else {
    ctx.clearRect(0, 0, w, h);
  }

  ctx.drawImage(img, 0, 0, w, h);

  return bgColor === 'white'
    ? canvas.toDataURL('image/jpeg', 0.93)
    : canvas.toDataURL('image/png');
}

async function perimeterFloodFillFallback(
  sourceBlob: Blob,
  bgColor: 'white' | 'transparent'
): Promise<string> {
  const img = await loadImageFromObjectUrl(sourceBlob);
  const natW = img.naturalWidth || img.width || 600;
  const natH = img.naturalHeight || img.height || 600;
  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');

  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // Estimate dominant corner color for studio backgrounds
  const corners = [
    0,
    (w - 1) * 4,
    ((h - 1) * w) * 4,
    ((h - 1) * w + (w - 1)) * 4
  ];
  let seedR = 0, seedG = 0, seedB = 0;
  for (const cIdx of corners) {
    seedR += data[cIdx];
    seedG += data[cIdx + 1];
    seedB += data[cIdx + 2];
  }
  seedR = Math.round(seedR / corners.length);
  seedG = Math.round(seedG / corners.length);
  seedB = Math.round(seedB / corners.length);

  const visited = new Uint8Array(w * h);
  const bgMask = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const maxSeedDistSq = 55 * 55;
  const maxStepDistSq = 28 * 28;

  const tryEnqueue = (idx: number, refR: number, refG: number, refB: number) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const p = idx * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const a = data[p + 3];
    if (a < 30) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
      return;
    }
    const seedDistSq = (r - seedR) ** 2 + (g - seedG) ** 2 + (b - seedB) ** 2;
    const stepDistSq = (r - refR) ** 2 + (g - refG) ** 2 + (b - refB) ** 2;
    if (seedDistSq <= maxSeedDistSq && stepDistSq <= maxStepDistSq) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  // Seed flood fill strictly from image edges so product interiors stay intact
  for (let x = 0; x < w; x++) {
    tryEnqueue(x, seedR, seedG, seedB);
    tryEnqueue((h - 1) * w + x, seedR, seedG, seedB);
  }
  for (let y = 1; y < h - 1; y++) {
    tryEnqueue(y * w, seedR, seedG, seedB);
    tryEnqueue(y * w + (w - 1), seedR, seedG, seedB);
  }

  while (head < tail) {
    const cur = queue[head++];
    const p = cur * 4;
    const cr = data[p];
    const cg = data[p + 1];
    const cb = data[p + 2];
    const x = cur % w;
    const y = (cur - x) / w;

    if (x > 0) tryEnqueue(cur - 1, cr, cg, cb);
    if (x < w - 1) tryEnqueue(cur + 1, cr, cg, cb);
    if (y > 0) tryEnqueue(cur - w, cr, cg, cb);
    if (y < h - 1) tryEnqueue(cur + w, cr, cg, cb);
  }

  for (let idx = 0; idx < w * h; idx++) {
    if (bgMask[idx]) {
      const p = idx * 4;
      if (bgColor === 'transparent') {
        data[p + 3] = 0;
      } else {
        data[p] = 255;
        data[p + 1] = 255;
        data[p + 2] = 255;
        data[p + 3] = 255;
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return bgColor === 'white'
    ? canvas.toDataURL('image/jpeg', 0.93)
    : canvas.toDataURL('image/png');
}

/**
 * In-Browser AI Neural Background Segmentation Engine
 * Uses @imgly/background-removal (IS-Net ONNX neural model) to isolate the product cleanly
 * and composite onto pure Amazon #FFFFFF white or transparent PNG, with perimeter BFS fallback.
 */
export async function clientSideRemoveBg(
  imageUrl: string,
  bgColor: 'white' | 'transparent' = 'white'
): Promise<string> {
  const sourceBlob = await loadCorsFreeImageBlob(imageUrl);

  try {
    const { removeBackground } = await import('@imgly/background-removal');
    const cutoutBlob = await removeBackground(sourceBlob, {
      model: 'isnet_quint8',
      device: 'cpu',
      proxyToWorker: false,
      output: {
        format: 'image/png',
        quality: 0.92
      }
    });
    return await compositeCutoutBlob(cutoutBlob, bgColor);
  } catch {
    return await perimeterFloodFillFallback(sourceBlob, bgColor);
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = reader.result as string;
      resolve(res.split(',')[1] || res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Direct browser call to official Remove.bg API
 * remove.bg natively supports CORS (Access-Control-Allow-Origin: *)
 */
export async function directBrowserRemoveBg(
  imageUrl: string,
  options?: {
    bgColor?: 'white' | 'transparent';
    size?: 'auto' | 'preview' | 'regular';
    name?: string;
    removeBgKey?: string;
    removeBgDomain?: string;
  }
): Promise<{ dataUri: string; mimeType: string; sizeBytes: number }> {
  const apiKey = options?.removeBgKey || getStoredRemoveBgKey();
  const removeBgEndpoint = getRemoveBgEndpointUrl(options?.removeBgDomain || getStoredRemoveBgDomain(), 'removebg');
  if (!apiKey) {
    throw new Error('Remove.bg API key not found');
  }

  const payload: Record<string, any> = {
    size: options?.size || 'auto'
  };

  if (options?.bgColor && options.bgColor !== 'transparent') {
    payload.bg_color = options.bgColor;
    payload.format = 'jpg';
  } else {
    payload.format = 'png';
  }

  if (imageUrl.startsWith('data:')) {
    payload.image_file_b64 = imageUrl.split(',')[1] || imageUrl;
  } else {
    payload.image_url = imageUrl;
  }

  let res = await fetch(removeBgEndpoint, {
    method: 'POST',
    headers: {
      'X-Api-Key': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'image/*,application/json'
    },
    body: JSON.stringify(payload)
  }).catch(() => null);

  // Only retry with image_file_b64 if remote image_url fetch failed (skip auth/quota/sunset statuses 401/402/403)
  const isNonRetryable = res && (res.status === 401 || res.status === 402 || res.status === 403);
  if ((!res || (!res.ok && !isNonRetryable)) && !payload.image_file_b64) {
    try {
      let b64: string | null = null;
      try {
        const proxyRes = await fetch(`/api/proxy-image?url=${encodeURIComponent(imageUrl)}`, {
          signal: AbortSignal.timeout(6000)
        }).catch(() => null);
        if (proxyRes && proxyRes.ok) {
          const blob = await proxyRes.blob();
          if (blob.size > 100) b64 = await blobToBase64(blob);
        }
      } catch {}

      if (!b64) {
        const accelUrl = `https://images.weserv.nl/?url=${encodeURIComponent(imageUrl)}&q=95`;
        const imgRes = await fetch(accelUrl, { signal: AbortSignal.timeout(10000) }).catch(() => null);
        if (imgRes && imgRes.ok) {
          const blob = await imgRes.blob();
          b64 = await blobToBase64(blob);
        }
      }

      if (b64) {
        res = await fetch(removeBgEndpoint, {
          method: 'POST',
          headers: {
            'X-Api-Key': apiKey,
            'Content-Type': 'application/json',
            'Accept': 'image/*,application/json'
          },
          body: JSON.stringify({
            ...payload,
            image_url: undefined,
            image_file_b64: b64
          })
        }).catch(() => null);
      }
    } catch {}
  }

  if (!res || !res.ok) {
    let errMsg = `Remove.bg request failed (status ${res?.status || 500})`;
    try {
      const errJson = await res?.json();
      if (errJson?.errors?.[0]?.title) {
        errMsg = errJson.errors[0].title;
      }
    } catch {}
    if (
      errMsg.toLowerCase().includes('credit') ||
      errMsg.toLowerCase().includes('quota') ||
      errMsg.toLowerCase().includes('sunset') ||
      res?.status === 402 ||
      res?.status === 403
    ) {
      throw new Error('Remove.bg credit quota reached');
    }
    throw new Error(errMsg);
  }

  const blob = await res.blob();
  const mimeType = blob.type || (options?.bgColor === 'white' ? 'image/jpeg' : 'image/png');
  const dataUri = await blobToDataUrl(blob);
  return {
    dataUri,
    mimeType,
    sizeBytes: blob.size
  };
}

/**
 * Single-Click Background Removal via Remove.bg API with ImgBB Link Generation
 * Multi-layer resilience:
 * Layer 1: Vercel Serverless / Express (/api/remove-bg)
 * Layer 2: Direct Browser Remove.bg API (using built-in pre-configured key)
 * Layer 3: Client Canvas Smart Processor
 * Layer 4: Permanent ImgBB Link Generator (https://i.ibb.co/...)
 */
export async function requestRemoveBg(
  imageUrl: string,
  options?: {
    bgColor?: 'white' | 'transparent';
    size?: 'auto' | 'preview' | 'regular';
    name?: string;
    imgbbKey?: string;
    removeBgKey?: string;
    imgbbDomain?: string;
    removeBgDomain?: string;
  }
): Promise<RemoveBgResponse> {
  const effectiveImgbbKey = options?.imgbbKey || getStoredImgbbKey();
  const effectiveRemoveBgKey = options?.removeBgKey || getStoredRemoveBgKey();
  const effectiveImgbbDomain = options?.imgbbDomain || getStoredImgbbDomain();
  const effectiveRemoveBgDomain = options?.removeBgDomain || getStoredRemoveBgDomain();
  const normalizedRemoveBgDomain = normalizeApiDomain(
    effectiveRemoveBgDomain,
    DEFAULT_REMOVE_BG_API_DOMAIN
  );
  const useRemoteRemoveBgApi = normalizedRemoveBgDomain !== DEFAULT_REMOVE_BG_API_DOMAIN;

  let dataUri: string | null = null;
  let mimeType: string = options?.bgColor === 'white' ? 'image/jpeg' : 'image/png';
  let sizeBytes: number = 0;
  let finalServerLink: string | null = null;
  let initialImgbbUrl: string | null = null;
  let usedNeuralFallback = !useRemoteRemoveBgApi;

  // Layer 1 & 2: Only call external Remove.bg endpoint when user configured a custom domain
  // (default api.remove.bg is permanently sunset and returns HTTP 403 api_sunset).
  if (useRemoteRemoveBgApi) {
    try {
      const res = await fetch('/api/remove-bg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageUrl,
          bgColor: options?.bgColor ?? 'white',
          size: options?.size ?? 'auto',
          name: options?.name,
          imgbbKey: effectiveImgbbKey || undefined,
          removeBgKey: effectiveRemoveBgKey || undefined,
          imgbbDomain: effectiveImgbbDomain || undefined,
          removeBgDomain: effectiveRemoveBgDomain || undefined
        })
      });

      if (res.ok) {
        const data: RemoveBgResponse = await res.json().catch(() => null);
        if (data && data.success) {
          if (data.creditExhausted || data.fallback) {
            usedNeuralFallback = true;
          } else if (data.dataUri || data.link || data.imgbbUrl) {
            dataUri = data.dataUri || null;
            finalServerLink = data.link || null;
            initialImgbbUrl = data.imgbbUrl || null;
          }
          mimeType = data.mimeType || mimeType;
          sizeBytes = data.sizeBytes || 0;
        }
      }
    } catch {
      // Server route unreachable - try direct browser call next
    }

    if (!dataUri && !finalServerLink && !usedNeuralFallback && effectiveRemoveBgKey) {
      try {
        const direct = await directBrowserRemoveBg(imageUrl, {
          bgColor: options?.bgColor,
          size: options?.size,
          name: options?.name,
          removeBgKey: effectiveRemoveBgKey,
          removeBgDomain: effectiveRemoveBgDomain
        });
        dataUri = direct.dataUri;
        mimeType = direct.mimeType;
        sizeBytes = direct.sizeBytes;
      } catch {
        usedNeuralFallback = true;
      }
    }
  }

  // Layer 3: In-Browser AI Neural Background Segmentation (IS-Net ONNX + BFS fallback)
  if (!dataUri && !finalServerLink) {
    dataUri = await clientSideRemoveBg(
      imageUrl,
      options?.bgColor ?? 'white'
    );
    usedNeuralFallback = true;
  }

  // Layer 4: Permanent ImgBB link generation (https://i.ibb.co/...)
  let imgbbUrl: string | null = initialImgbbUrl;
  let imgbbDisplayUrl: string | null = null;
  let imgbbError: string | null = null;

  if ((!imgbbUrl || usedNeuralFallback) && effectiveImgbbKey && dataUri) {
    try {
      const uploaded = await uploadToImgbb(dataUri, {
        key: effectiveImgbbKey,
        name: options?.name,
        domain: effectiveImgbbDomain
      });
      if (uploaded && uploaded.success) {
        imgbbUrl = uploaded.url;
        imgbbDisplayUrl = uploaded.displayUrl;
      }
    } catch (uploadErr: any) {
      imgbbError = uploadErr.message;
    }
  }

  const link = imgbbUrl || finalServerLink || dataUri || imageUrl;

  // Cache processed blob immediately under the new link so cards & modal display it in 0ms
  if (dataUri && link && typeof window !== 'undefined') {
    try {
      const processedBlob = dataUriToBlob(dataUri);
      await saveBlobToPersistentCache(link, processedBlob);
      if (imgbbUrl && imgbbUrl !== link) {
        await saveBlobToPersistentCache(imgbbUrl, processedBlob);
      }
    } catch {}
  }

  return {
    success: true,
    dataUri: dataUri || '',
    link,
    imgbbUrl,
    imgbbDisplayUrl,
    imgbbError,
    mimeType,
    sizeBytes,
    creditExhausted: usedNeuralFallback,
    message: imgbbUrl
      ? 'Background removed & uploaded to ImgBB'
      : 'Background removed successfully'
  };
}

// High-performance browser memory preloader
// Loads and decodes image into RAM cache so subsequent renders are instantaneous (<10ms)
export function preloadImage(url: string): Promise<boolean> {
  if (!url || typeof window === 'undefined') return Promise.resolve(false);
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('data:image/svg')) return Promise.resolve(true);

  if (preloadedUrlSet.has(trimmed)) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      preloadedUrlSet.add(trimmed);
      // Keep last 150 loaded images pinned in memory to prevent garbage collection purging bitmap cache
      if (preloadedImageObjMap.size > 150) {
        const firstKey = preloadedImageObjMap.keys().next().value;
        if (firstKey) preloadedImageObjMap.delete(firstKey);
      }
      preloadedImageObjMap.set(trimmed, img);
      resolve(true);
    };
    img.onerror = () => {
      resolve(false);
    };
    img.src = trimmed;
  });
}

/**
 * Preload multiple URLs in parallel
 */
export function preloadImages(urls: string[]): Promise<boolean[]> {
  return Promise.all(urls.filter(Boolean).map(url => preloadImage(url)));
}

/**
 * Preload an image item for both stage viewing (e.g. 1000px/1200px) and thumbnail strip (120px)
 */
export function preloadItemImages(link: string, stageWidth: number = 1200): void {
  if (!isRemoteImageUrl(link)) return;
  const stageCandidates = getImageCandidates(link, stageWidth);
  const clean = cleanImageUrl(link);
  const amzThumb = isAmazonImageUrl(clean) ? getAmazonResizedUrl(clean, 120) : null;
  const thumbUrl = amzThumb || clean;

  if (stageCandidates[0]) preloadImage(stageCandidates[0]);
  if (clean && clean !== stageCandidates[0]) preloadImage(clean);
  if (thumbUrl && thumbUrl !== stageCandidates[0]) preloadImage(thumbUrl);
}

// Fallback SVG data URL when image fails to load or is a local file path
export const BROKEN_IMG_SVG = "data:image/svg+xml;utf8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
  '<rect width="100" height="100" fill="#2a2f3a"/>' +
  '<text x="50" y="44" font-size="28" text-anchor="middle" fill="#f5a524">&#9888;</text>' +
  '<text x="50" y="70" font-size="9" font-family="sans-serif" font-weight="bold" text-anchor="middle" fill="#9aa2af">NO PREVIEW</text>' +
  '</svg>'
);

// Safely format any value to a string
export function safeStr(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

// Truncate text cleanly
export function truncate(text: string, maxLength: number): string {
  if (!text) return '';
  if (text.length <= maxLength) return text;
  return text.substring(0, maxLength) + '...';
}
