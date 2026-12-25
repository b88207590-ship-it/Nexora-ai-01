import type { ImageAspectRatio, ImageStylePreset } from '../types';

export interface StoredGalleryEntry {
  id: string;
  storedId?: string | null;
  imageUrl?: string | null;
  dataUrl: string;
  mimeType: string;
  prompt: string;
  style: ImageStylePreset;
  aspectRatio: ImageAspectRatio;
  quality: 'standard' | 'hd' | 'ultra';
  mode: 'generate' | 'edit' | 'variation' | 'enhance' | 'remove_bg' | 'search';
  width: number;
  height: number;
  provider: string;
  model: string;
  sourceLabel?: string;
  license?: string;
  photoUrl?: string;
  status: 'completed';
  createdAt: string;
}

const DB_NAME = 'nexora_image_gallery_v1';
const STORE_NAME = 'images';
const MAX_LOCAL_IMAGES = 24;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadLocalGalleryImages(): Promise<StoredGalleryEntry[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as StoredGalleryEntry[]) : [];
        rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        resolve(rows.slice(0, MAX_LOCAL_IMAGES));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    } finally {
      db.close();
    }
  });
}

export async function saveLocalGalleryImage(entry: StoredGalleryEntry): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });

    // Keep storage bounded for low-memory Android devices
    const all = await loadLocalGalleryImages();
    if (all.length > MAX_LOCAL_IMAGES) {
      const dbPrune = await openDb();
      if (!dbPrune) return;
      const toDrop = all.slice(MAX_LOCAL_IMAGES);
      const tx = dbPrune.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const old of toDrop) store.delete(old.id);
      dbPrune.close();
    }
  } catch {
    // Gracefully skip persistence if quota blocked
  }
}

export async function deleteLocalGalleryImage(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } finally {
    db.close();
  }
}

export async function clearLocalGalleryImages(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } finally {
    db.close();
  }
}

/**
 * Downscales large uploaded photos on mobile/Android devices before base64 upload
 * to save memory and upload bandwidth while preserving crisp editing quality.
 */
export async function compressReferenceImage(
  file: File,
  maxDimension = 1600,
): Promise<{ name: string; mimeType: string; data: string; previewUrl: string }> {
  const originalDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read selected image.'));
    reader.readAsDataURL(file);
  });

  if (file.size <= 900 * 1024 && file.type === 'image/png') {
    const comma = originalDataUrl.indexOf(',');
    return {
      name: file.name,
      mimeType: file.type,
      data: comma >= 0 ? originalDataUrl.slice(comma + 1) : originalDataUrl,
      previewUrl: originalDataUrl,
    };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(1, Math.round((img.naturalWidth || 1024) * scale));
      const h = Math.max(1, Math.round((img.naturalHeight || 1024) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        const comma = originalDataUrl.indexOf(',');
        resolve({
          name: file.name,
          mimeType: file.type || 'image/jpeg',
          data: comma >= 0 ? originalDataUrl.slice(comma + 1) : originalDataUrl,
          previewUrl: originalDataUrl,
        });
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      const outMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      const dataUrl = canvas.toDataURL(outMime, 0.86);
      const comma = dataUrl.indexOf(',');
      resolve({
        name: file.name,
        mimeType: outMime,
        data: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
        previewUrl: dataUrl,
      });
    };
    img.onerror = () => {
      const comma = originalDataUrl.indexOf(',');
      resolve({
        name: file.name,
        mimeType: file.type || 'image/jpeg',
        data: comma >= 0 ? originalDataUrl.slice(comma + 1) : originalDataUrl,
        previewUrl: originalDataUrl,
      });
    };
    img.src = originalDataUrl;
  });
}
