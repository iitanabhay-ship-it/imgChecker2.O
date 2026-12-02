/**
 * Persistent Image Cache Engine (IndexedDB + RAM ObjectURL Cache)
 * 
 * Ensures that once an image is loaded, it is saved persistently on the user's device.
 * When the user scrolls, revisits products, navigates SKUs, or refreshes the page:
 * images load instantly (0ms) from local storage without re-downloading over the network.
 */

const DB_NAME = 'AmazonViewer_PersistentImageCache_v2';
const STORE_NAME = 'images';
const DB_VERSION = 1;
const MAX_CACHE_ENTRIES = 3000; // Store up to 3,000 images locally

// Clean up any old v1 database to remove invalid blobs
if (typeof window !== 'undefined' && window.indexedDB) {
  try {
    indexedDB.deleteDatabase('AmazonViewer_PersistentImageCache_v1');
  } catch {}
}

// L1 Memory Cache: url -> blobUrl (Instant 0ms synchronous access)
const ramBlobUrlCache = new Map<string, string>();
const inFlightPromises = new Map<string, Promise<string | null>>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

// Initialize IndexedDB
function getDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event: any) => {
        const db = event.target.result as IDBDatabase;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'url' });
          store.createIndex('timestamp', 'timestamp', { unique: false });
        }
      };

      request.onsuccess = (event: any) => {
        resolve(event.target.result as IDBDatabase);
      };

      request.onerror = () => {
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

/**
 * Synchronous L1 Check:
 * If this image has already been loaded and converted to an ObjectURL in memory,
 * returns it immediately with 0ms delay.
 */
export function getSynchronousCachedUrl(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return ramBlobUrlCache.get(trimmed) || null;
}

/**
 * Asynchronous L2 Check (IndexedDB):
 * Checks if the image is stored on disk in IndexedDB.
 * If found, creates an ObjectURL, pins it into L1 RAM, and returns it.
 */
export async function getPersistentCachedUrl(url: string): Promise<string | null> {
  if (!url) return null;
  const trimmed = url.trim();

  // 1. Check L1 RAM cache first
  const ramUrl = ramBlobUrlCache.get(trimmed);
  if (ramUrl) return ramUrl;

  // 2. Check if already in-flight
  if (inFlightPromises.has(trimmed)) {
    return inFlightPromises.get(trimmed)!;
  }

  const lookupPromise = (async () => {
    try {
      const db = await getDb();
      if (!db) return null;

      return new Promise<string | null>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const request = store.get(trimmed);

          request.onsuccess = () => {
            const result = request.result;
            if (result && result.blob) {
              const blobUrl = URL.createObjectURL(result.blob);
              ramBlobUrlCache.set(trimmed, blobUrl);
              resolve(blobUrl);
            } else {
              resolve(null);
            }
          };

          request.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    } catch {
      return null;
    } finally {
      inFlightPromises.delete(trimmed);
    }
  })();

  inFlightPromises.set(trimmed, lookupPromise);
  return lookupPromise;
}

/**
 * Save an image Blob to persistent storage (IndexedDB + RAM)
 */
export async function saveBlobToPersistentCache(url: string, blob: Blob): Promise<string> {
  const trimmed = url.trim();
  const blobUrl = URL.createObjectURL(blob);
  ramBlobUrlCache.set(trimmed, blobUrl);

  try {
    const db = await getDb();
    if (!db) return blobUrl;

    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put({
      url: trimmed,
      blob,
      size: blob.size,
      timestamp: Date.now()
    });

    // Prune old entries if exceeding cache limit (LRU)
    tx.oncomplete = () => {
      pruneCacheIfNeeded(db);
    };
  } catch (err) {
    console.warn('[ImageCache] Error saving to IndexedDB:', err);
  }

  return blobUrl;
}

/**
 * Invalidate and delete a cached URL from both RAM and IndexedDB
 */
export async function deleteCachedUrl(url: string): Promise<void> {
  if (!url) return;
  const trimmed = url.trim();
  const existing = ramBlobUrlCache.get(trimmed);
  if (existing) {
    try {
      URL.revokeObjectURL(existing);
    } catch {}
    ramBlobUrlCache.delete(trimmed);
  }

  try {
    const db = await getDb();
    if (db) {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(trimmed);
    }
  } catch {}
}

/**
 * Capture an already rendered HTMLImageElement into persistent cache
 * Uses HTML5 Canvas to serialize the rendered image without any additional network request!
 */
export async function cacheRenderedImageElement(url: string, img: HTMLImageElement): Promise<string | null> {
  if (!url || !img) return null;
  // Strict check: must have rendered with real dimensions and not be a placeholder/broken image
  if (!img.complete || img.naturalWidth < 40 || img.naturalHeight < 40) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('data:image/svg')) return null;

  // If already in RAM, no need to re-capture
  if (ramBlobUrlCache.has(trimmed)) {
    return ramBlobUrlCache.get(trimmed)!;
  }

  // Canvas extraction (Fastest, 0 network requests)
  try {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(b => resolve(b), 'image/jpeg', 0.88);
      });

      // Must be a valid image file (> 1KB)
      if (blob && blob.size > 1024) {
        return await saveBlobToPersistentCache(trimmed, blob);
      }
    }
  } catch {
    // If canvas is tainted by CORS, do not store corrupt data
  }

  return null;
}

/**
 * Background auto-pruning to keep cache bounded
 */
async function pruneCacheIfNeeded(db: IDBDatabase) {
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const countRequest = store.count();

    countRequest.onsuccess = () => {
      const count = countRequest.result;
      if (count > MAX_CACHE_ENTRIES) {
        const excess = count - MAX_CACHE_ENTRIES;
        const index = store.index('timestamp');
        const cursorRequest = index.openCursor();
        let deleted = 0;

        cursorRequest.onsuccess = (e: any) => {
          const cursor = e.target.result;
          if (cursor && deleted < excess) {
            cursor.delete();
            deleted++;
            cursor.continue();
          }
        };
      }
    };
  } catch {}
}

/**
 * Get total number of images saved in offline persistent cache
 */
export async function getPersistentCachedImageCount(): Promise<number> {
  try {
    const db = await getDb();
    if (!db) return ramBlobUrlCache.size;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const countReq = store.count();
        countReq.onsuccess = () => resolve(countReq.result);
        countReq.onerror = () => resolve(ramBlobUrlCache.size);
      } catch {
        resolve(ramBlobUrlCache.size);
      }
    });
  } catch {
    return ramBlobUrlCache.size;
  }
}

/**
 * Clear all cached images from both RAM and IndexedDB
 */
export async function clearPersistentImageCache(): Promise<void> {
  // Revoke all RAM blob URLs to release memory
  for (const blobUrl of ramBlobUrlCache.values()) {
    try {
      URL.revokeObjectURL(blobUrl);
    } catch {}
  }
  ramBlobUrlCache.clear();

  try {
    const db = await getDb();
    if (db) {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();
    }
  } catch (err) {
    console.warn('[ImageCache] Error clearing cache:', err);
  }
}
