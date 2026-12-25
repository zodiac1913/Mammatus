import { dlopen, FFIType, suffix, ptr } from "bun:ffi";
import path from "path";

// Load the Zig shared library
const libPath = path.resolve(import.meta.dir, "../../lib/libmammatus_storage.so");

let lib: ReturnType<typeof dlopen>;

try {
  lib = dlopen(libPath, {
    storage_init: {
      args: [FFIType.ptr, FFIType.u64],
      returns: FFIType.i32,
    },
    storage_mkdir: {
      args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64],
      returns: FFIType.i32,
    },
    storage_write_file: {
      args: [
        FFIType.ptr,
        FFIType.u64,
        FFIType.ptr,
        FFIType.u64,
        FFIType.ptr,
        FFIType.u64,
      ],
      returns: FFIType.i32,
    },
    storage_read_file: {
      args: [
        FFIType.ptr,
        FFIType.u64,
        FFIType.ptr,
        FFIType.u64,
        FFIType.ptr,
        FFIType.ptr,
      ],
      returns: FFIType.i32,
    },
    storage_free_buffer: {
      args: [FFIType.ptr, FFIType.u64],
      returns: FFIType.void,
    },
    storage_delete_file: {
      args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64],
      returns: FFIType.i32,
    },
    storage_delete_dir: {
      args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64],
      returns: FFIType.i32,
    },
    storage_file_size: {
      args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64],
      returns: FFIType.i64,
    },
    storage_exists: {
      args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64],
      returns: FFIType.i32,
    },
  });
} catch (err) {
  console.error(`Failed to load Zig storage library from ${libPath}:`, err);
  console.warn("Falling back to filesystem-based storage (no Zig)");
  // We'll provide a JS fallback below
}

// ------------------------------------------------------------
// Path safety. Storage paths are built as <data>/<userId>/<relPath> (in both
// the Zig library and the JS fallback) with no further checks, and relPath
// ultimately comes from user-controlled names. Reject anything that could
// leave the user's own directory before it reaches disk.
// ------------------------------------------------------------
export class UnsafePathError extends Error {
  constructor(message = "Unsafe storage path") {
    super(message);
    this.name = "UnsafePathError";
  }
}

const STORAGE_OWNER_RE = /^[A-Za-z0-9_-]+$/; // UUIDs and "_public"

export function isSafeStoragePath(userId: string, relPath: string): boolean {
  if (typeof userId !== "string" || !STORAGE_OWNER_RE.test(userId)) return false;
  if (typeof relPath !== "string" || relPath.includes("\0")) return false;
  // No ".." segment (either slash style); names like "a..b" are fine
  return !relPath.split(/[\\/]/).some((seg) => seg === "..");
}

function assertSafePath(userId: string, relPath: string): void {
  if (!isSafeStoragePath(userId, relPath)) throw new UnsafePathError();
}

function toBuffer(str: string): Buffer {
  return Buffer.from(str, "utf-8");
}

export function storageInit(dataDir: string): number {
  // Always set fallback dir so readFile fallback works
  fallbackDataDir = dataDir;
  if (!lib) return initFallback(dataDir);
  const buf = toBuffer(dataDir);
  return lib.symbols.storage_init(ptr(buf), buf.length) as number;
}

export function storageMkdir(userId: string, dirPath: string): number {
  assertSafePath(userId, dirPath); // throws -> request rejected before any DB row
  if (!lib) return mkdirFallback(userId, dirPath);
  const userBuf = toBuffer(userId);
  const pathBuf = toBuffer(dirPath);
  return lib.symbols.storage_mkdir(
    ptr(userBuf),
    userBuf.length,
    ptr(pathBuf),
    pathBuf.length
  ) as number;
}

export function storageWriteFile(
  userId: string,
  filePath: string,
  content: Buffer
): number {
  assertSafePath(userId, filePath); // throws -> request rejected before any DB row
  if (!lib) return writeFileFallback(userId, filePath, content);
  const userBuf = toBuffer(userId);
  const pathBuf = toBuffer(filePath);
  return lib.symbols.storage_write_file(
    ptr(userBuf),
    userBuf.length,
    ptr(pathBuf),
    pathBuf.length,
    ptr(content),
    content.length
  ) as number;
}

export function storageReadFile(
  userId: string,
  filePath: string
): Buffer | null {
  if (!isSafeStoragePath(userId, filePath)) return null;
  // Always use the JS fallback for reads — the FFI pointer passing
  // for large files is unreliable with Bun's current FFI implementation
  return readFileFallback(userId, filePath);
}

export function storageDeleteFile(userId: string, filePath: string): number {
  if (!isSafeStoragePath(userId, filePath)) return -1;
  if (!lib) return deleteFileFallback(userId, filePath);
  const userBuf = toBuffer(userId);
  const pathBuf = toBuffer(filePath);
  return lib.symbols.storage_delete_file(
    ptr(userBuf),
    userBuf.length,
    ptr(pathBuf),
    pathBuf.length
  ) as number;
}

export function storageDeleteDir(userId: string, dirPath: string): number {
  if (!isSafeStoragePath(userId, dirPath)) return -1;
  if (!lib) return deleteDirFallback(userId, dirPath);
  const userBuf = toBuffer(userId);
  const pathBuf = toBuffer(dirPath);
  return lib.symbols.storage_delete_dir(
    ptr(userBuf),
    userBuf.length,
    ptr(pathBuf),
    pathBuf.length
  ) as number;
}

export function storageFileSize(userId: string, filePath: string): number {
  if (!isSafeStoragePath(userId, filePath)) return -1;
  if (!lib) return fileSizeFallback(userId, filePath);
  const userBuf = toBuffer(userId);
  const pathBuf = toBuffer(filePath);
  return Number(
    lib.symbols.storage_file_size(
      ptr(userBuf),
      userBuf.length,
      ptr(pathBuf),
      pathBuf.length
    )
  );
}

export function storageExists(userId: string, filePath: string): boolean {
  if (!isSafeStoragePath(userId, filePath)) return false;
  if (!lib) return existsFallback(userId, filePath);
  const userBuf = toBuffer(userId);
  const pathBuf = toBuffer(filePath);
  return (
    (lib.symbols.storage_exists(
      ptr(userBuf),
      userBuf.length,
      ptr(pathBuf),
      pathBuf.length
    ) as number) === 1
  );
}

// ============================================================
// JS Fallback (for development without the Zig library built)
// ============================================================
import fs from "fs";

let fallbackDataDir = "./data";

function initFallback(dataDir: string): number {
  fallbackDataDir = dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  return 0;
}

function mkdirFallback(userId: string, dirPath: string): number {
  fs.mkdirSync(path.join(fallbackDataDir, userId, dirPath), {
    recursive: true,
  });
  return 0;
}

function writeFileFallback(
  userId: string,
  filePath: string,
  content: Buffer
): number {
  const full = path.join(fallbackDataDir, userId, filePath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return 0;
}

function readFileFallback(userId: string, filePath: string): Buffer | null {
  try {
    return fs.readFileSync(path.join(fallbackDataDir, userId, filePath));
  } catch {
    return null;
  }
}

function deleteFileFallback(userId: string, filePath: string): number {
  try {
    fs.unlinkSync(path.join(fallbackDataDir, userId, filePath));
    return 0;
  } catch {
    return -1;
  }
}

function deleteDirFallback(userId: string, dirPath: string): number {
  try {
    fs.rmdirSync(path.join(fallbackDataDir, userId, dirPath));
    return 0;
  } catch {
    return -1;
  }
}

function fileSizeFallback(userId: string, filePath: string): number {
  try {
    return fs.statSync(path.join(fallbackDataDir, userId, filePath)).size;
  } catch {
    return -1;
  }
}

function existsFallback(userId: string, filePath: string): boolean {
  return fs.existsSync(path.join(fallbackDataDir, userId, filePath));
}
