// Build a Content-Disposition header value that is safe for any file name.
//
// File names are user-controlled, so they must never be dropped straight into
// a header: a quote or control character (CR/LF) could break out of the
// filename="..." value. This emits an ASCII-only fallback plus an RFC 5987
// filename* with the real (percent-encoded UTF-8) name for modern browsers.
export function contentDisposition(
  type: "attachment" | "inline",
  filename: string,
): string {
  const clean =
    String(filename ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim() || "download";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["\\%]/g, "_");
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// A single file or folder NAME (not a path). Returns an error message, or null
// when the name is fine. Names must not contain slashes (they would create or
// escape nested paths) or control characters, and "." / ".." are reserved.
export function itemNameError(name: unknown): string | null {
  if (typeof name !== "string" || name.trim() === "") return "A name is required";
  if (name.length > 255) return "Name is too long (255 characters max)";
  if (name === "." || name === "..") return 'The name "." or ".." is not allowed';
  if (/[\\/]/.test(name)) return "Names can't contain / or \\";
  if (/[\u0000-\u001f\u007f]/.test(name)) return "Names can't contain control characters";
  return null;
}
