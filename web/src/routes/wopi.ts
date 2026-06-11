import { Hono } from "hono";
import { db } from "../db/client";
import { storageReadFile, storageWriteFile } from "../storage/ffi";
import { authMiddleware } from "../middleware/auth";
import crypto from "crypto";

export const wopiRoutes = new Hono();

// ============================================================
// OnlyOffice Document Server Integration
// 
// How it works:
// 1. Frontend requests an editing session via POST /wopi/session/:fileId
// 2. We return a config object that the OnlyOffice JS editor uses
// 3. OnlyOffice editor loads in an iframe on the frontend
// 4. When user saves, OnlyOffice calls our callback URL with the file
// 5. We download the file from OnlyOffice and save it to storage
// ============================================================

const ONLYOFFICE_URL = process.env.ONLYOFFICE_URL || "http://localhost:8000";

// Get document type from mime type
function getDocumentType(mimeType: string): string {
  if (mimeType.includes("spreadsheet") || mimeType.includes("excel") || mimeType.includes("xlsx") || mimeType.includes("ods") || mimeType.includes("csv")) {
    return "cell";
  }
  if (mimeType.includes("presentation") || mimeType.includes("powerpoint") || mimeType.includes("pptx") || mimeType.includes("odp")) {
    return "slide";
  }
  return "word";
}

// Get file extension
function getFileExtension(filename: string): string {
  const parts = filename.split(".");
  return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : "docx";
}

// Create editing session - returns OnlyOffice editor config
wopiRoutes.post("/session/:fileId", authMiddleware, async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("fileId");

  const files = await db`
    SELECT id, name, path, mime_type, size, updated_at
    FROM files WHERE id = ${fileId} AND user_id = ${user.sub}
  `;

  if (files.length === 0) {
    return c.json({ error: "File not found" }, 404);
  }

  const file = files[0];
  const fileExt = getFileExtension(file.name);
  const documentType = getDocumentType(file.mime_type);

  // Generate a unique key for this editing session (changes when file changes)
  const docKey = crypto
    .createHash("md5")
    .update(`${fileId}-${file.updated_at}`)
    .digest("hex");

  // The callback URL that OnlyOffice will call when saving
  const callbackUrl = `http://localhost:3000/wopi/callback/${fileId}`;

  // The URL where OnlyOffice will download the file
  const fileUrl = `http://localhost:3000/wopi/download/${fileId}?key=${docKey}`;

  // OnlyOffice editor config
  const config = {
    document: {
      fileType: fileExt,
      key: docKey,
      title: file.name,
      url: fileUrl,
      permissions: {
        download: true,
        edit: true,
        print: true,
        review: true,
      },
    },
    documentType: documentType,
    editorConfig: {
      callbackUrl: callbackUrl,
      lang: "en",
      mode: "edit",
      user: {
        id: user.sub,
        name: user.username,
      },
      customization: {
        autosave: true,
        forcesave: true,
        chat: false,
        comments: true,
        compactHeader: false,
        compactToolbar: false,
        feedback: false,
        help: false,
      },
    },
  };

  return c.json({
    config,
    onlyofficeUrl: ONLYOFFICE_URL,
  });
});

// File download endpoint for OnlyOffice to fetch file content
wopiRoutes.get("/download/:fileId", async (c) => {
  const fileId = c.req.param("fileId");

  const files = await db`
    SELECT path, mime_type, user_id FROM files WHERE id = ${fileId}
  `;

  if (files.length === 0) {
    return c.json({ error: "File not found" }, 404);
  }

  const file = files[0];
  const content = storageReadFile(file.user_id, file.path);

  if (!content) {
    return c.json({ error: "File not found on disk" }, 404);
  }

  return new Response(content, {
    headers: {
      "Content-Type": file.mime_type,
      "Content-Disposition": `attachment; filename="file.${getFileExtension(file.path)}"`,
    },
  });
});

// Callback from OnlyOffice when document is saved
wopiRoutes.post("/callback/:fileId", async (c) => {
  const fileId = c.req.param("fileId");
  const body = await c.req.json();

  // OnlyOffice status codes:
  // 0 - no document with key found
  // 1 - document is being edited
  // 2 - document is ready for saving (user closed editor)
  // 3 - document saving error
  // 4 - document closed with no changes
  // 6 - document is being edited but forcesave requested
  // 7 - force saving error

  if (body.status === 2 || body.status === 6) {
    // Document needs to be saved
    const downloadUrl = body.url;

    if (!downloadUrl) {
      return c.json({ error: 1 }); // Signal error to OnlyOffice
    }

    try {
      // Download the saved document from OnlyOffice
      const response = await fetch(downloadUrl);
      if (!response.ok) {
        console.error(`Failed to download saved doc: ${response.status}`);
        return c.json({ error: 1 });
      }

      const content = Buffer.from(await response.arrayBuffer());

      // Get file info
      const files = await db`
        SELECT path, user_id FROM files WHERE id = ${fileId}
      `;

      if (files.length === 0) {
        return c.json({ error: 1 });
      }

      const file = files[0];

      // Write to storage
      const result = storageWriteFile(file.user_id, file.path, content);
      if (result !== 0) {
        console.error("Failed to write file to storage");
        return c.json({ error: 1 });
      }

      // Update metadata
      await db`
        UPDATE files SET size = ${content.length}, updated_at = now() WHERE id = ${fileId}
      `;

      console.log(`File saved: ${file.path} (${content.length} bytes)`);
    } catch (err) {
      console.error("Callback save error:", err);
      return c.json({ error: 1 });
    }
  }

  // Return success (error: 0 means OK in OnlyOffice callback protocol)
  return c.json({ error: 0 });
});
