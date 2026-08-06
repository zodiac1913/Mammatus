import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;
import 'auth_service.dart';
import 'compression_service.dart';
import '../models/sync_config.dart';

class SyncService {
  final AuthService _auth = AuthService();
  final SyncConfig config = SyncConfig();
  bool _syncing = false;
  String? _syncFolder;
  Function(String)? onStatusChange;
  Function(String)? onLog;

  bool get isSyncing => _syncing;
  String? get syncFolder => _syncFolder;

  Future<void> setSyncFolder(String path) async {
    _syncFolder = path;
    await config.load(path);
  }

  Future<Map<String, String>> _headers() async {
    final token = await _auth.token;
    return {
      'Authorization': 'Bearer $token',
      'Content-Type': 'application/json',
    };
  }

  Future<String> _serverUrl() async {
    return (await _auth.serverUrl)!;
  }

  /// Get server file state
  Future<List<Map<String, dynamic>>> getServerState() async {
    final server = await _serverUrl();
    final headers = await _headers();

    final response = await http.get(
      Uri.parse('$server/api/sync/state'),
      headers: headers,
    );

    if (response.statusCode != 200) {
      throw Exception('Server state failed (${response.statusCode}): ${response.body.length > 200 ? response.body.substring(0, 200) : response.body}');
    }

    final data = jsonDecode(response.body);
    return List<Map<String, dynamic>>.from(data['files']);
  }

  /// Get local file state (respects sync config)
  Map<String, FileInfo> getLocalState(String folder) {
    final result = <String, FileInfo>{};
    final dir = Directory(folder);

    if (!dir.existsSync()) return result;

    for (final entity in dir.listSync(recursive: true)) {
      final relativePath = p.relative(entity.path, from: folder);

      // Skip hidden files and lightning config
      if (relativePath.startsWith('.')) continue;

      // Check sync config
      if (!config.shouldSync(relativePath)) continue;

      if (entity is File) {
        final stat = entity.statSync();
        result[relativePath] = FileInfo(
          path: relativePath,
          size: stat.size,
          modified: stat.modified,
          isDirectory: false,
        );
      } else if (entity is Directory) {
        result[relativePath] = FileInfo(
          path: relativePath,
          size: 0,
          modified: entity.statSync().modified,
          isDirectory: true,
        );
      }
    }

    return result;
  }

  /// Perform a full sync cycle
  Future<SyncResult> sync() async {
    if (_syncing) {
      return SyncResult(
        uploaded: 0,
        downloaded: 0,
        deleted: 0,
        errors: ['Already syncing'],
      );
    }
    if (_syncFolder == null) {
      return SyncResult(
        uploaded: 0,
        downloaded: 0,
        deleted: 0,
        errors: ['No sync folder set'],
      );
    }

    _syncing = true;
    onStatusChange?.call('Syncing...');

    int uploaded = 0;
    int downloaded = 0;
    int deleted = 0;
    final errors = <String>[];

    try {
      final serverFiles = await getServerState();
      final localFiles = getLocalState(_syncFolder!);

      // Build server path map
      final serverMap = <String, Map<String, dynamic>>{};
      for (final f in serverFiles) {
        serverMap[f['path']] = f;
      }

      // Upload local files not on server or newer
      for (final entry in localFiles.entries) {
        if (entry.value.isDirectory) continue;
        if (!config.shouldSync(entry.key)) continue;

        final serverFile = serverMap[entry.key];
        if (serverFile == null) {
          // File exists locally but not on server — upload
          try {
            await _uploadFile(entry.key);
            uploaded++;
            onLog?.call('\u2191 ${entry.key}');
          } catch (e) {
            errors.add('Upload failed: ${entry.key} - $e');
          }
        } else {
          // Both exist — check if local is actually newer AND different
          final serverModified = DateTime.parse(serverFile['updated_at']);
          final serverSize = serverFile['size'] is int
              ? serverFile['size'] as int
              : int.tryParse(serverFile['size'].toString()) ?? -1;

          // Skip if size matches and local isn't meaningfully newer
          if (entry.value.size == serverSize &&
              !entry.value.modified.isAfter(
                serverModified.add(const Duration(seconds: 5)),
              )) {
            continue; // File hasn't changed, skip upload
          }

          // Local is newer or different size — upload
          if (entry.value.modified.isAfter(
            serverModified.add(const Duration(seconds: 2)),
          )) {
            try {
              await _uploadFile(entry.key);
              uploaded++;
              onLog?.call('\u2191 ${entry.key} (updated)');
            } catch (e) {
              errors.add('Upload failed: ${entry.key} - $e');
            }
          }
        }
      }

      // Download server files not local or newer
      for (final serverFile in serverFiles) {
        final serverPath = serverFile['path'] as String;

        if (!config.shouldSync(serverPath)) continue;

        if (serverFile['is_directory'] == true) {
          final dirPath = p.join(_syncFolder!, serverPath);
          Directory(dirPath).createSync(recursive: true);
          continue;
        }

        final localFile = localFiles[serverPath];
        final serverSize = serverFile['size'] is int
            ? serverFile['size'] as int
            : int.tryParse(serverFile['size'].toString()) ?? -1;

        if (localFile == null) {
          // Exists on server but not locally — download
          try {
            final serverModified = DateTime.parse(serverFile['updated_at']);
            await _downloadFile(serverPath, serverModified);
            downloaded++;
            onLog?.call('\u2193 $serverPath');
          } catch (e) {
            errors.add('Download failed: $serverPath - $e');
          }
        } else {
          // Both exist — only download if server version is actually different
          final serverModified = DateTime.parse(serverFile['updated_at']);

          // Skip if size matches and server isn't meaningfully newer
          // This prevents re-downloading when setLastModified failed
          if (localFile.size == serverSize) {
            // Same size — only re-download if server is significantly newer (>5s)
            if (!serverModified.isAfter(
              localFile.modified.add(const Duration(seconds: 5)),
            )) {
              continue; // File hasn't changed, skip
            }
          }

          // Different size OR server is newer — download
          if (serverSize != localFile.size ||
              serverModified.isAfter(
                localFile.modified.add(const Duration(seconds: 2)),
              )) {
            try {
              await _downloadFile(serverPath, serverModified);
              downloaded++;
              onLog?.call('\u2193 $serverPath (updated)');
            } catch (e) {
              errors.add('Download failed: $serverPath - $e');
            }
          }
        }
      }

      // Save config after sync
      await config.save(_syncFolder!);
      onStatusChange?.call('Sync complete');
    } catch (e) {
      errors.add('Sync error: $e');
      onStatusChange?.call('Sync failed');
    } finally {
      _syncing = false;
    }

    return SyncResult(
      uploaded: uploaded,
      downloaded: downloaded,
      deleted: deleted,
      errors: errors,
    );
  }

  /// Upload a file using chunked upload, with optional compression
  Future<void> _uploadFile(String relativePath) async {
    final server = await _serverUrl();
    final token = await _auth.token;
    final localPath = p.join(_syncFolder!, relativePath);
    final file = File(localPath);

    Uint8List fileBytes = await file.readAsBytes();
    int originalSize = fileBytes.length;

    // Compress if configured for server compression
    bool compressed = false;
    if (config.shouldCompressForUpload(relativePath) &&
        !CompressionService.isAlreadyCompressed(relativePath)) {
      fileBytes = CompressionService.compress(fileBytes);
      compressed = true;
      onLog?.call(
        '  compressed ${_formatSize(originalSize)} \u2192 ${_formatSize(fileBytes.length)}',
      );
    }

    final fileSize = fileBytes.length;
    const chunkSize = 10 * 1024 * 1024; // 10MB
    final totalChunks = (fileSize / chunkSize).ceil();

    // Use forward slashes for the relative path (server expects Unix paths)
    final normalizedPath = relativePath.replaceAll('\\', '/');

    for (int i = 0; i < totalChunks; i++) {
      final start = i * chunkSize;
      final end = (start + chunkSize > fileSize) ? fileSize : start + chunkSize;
      final chunk = fileBytes.sublist(start, end);

      final response = await http.post(
        Uri.parse('$server/api/upload'),
        headers: {
          'Authorization': 'Bearer $token',
          'x-file-name': p.basename(relativePath),
          'x-chunk-index': '$i',
          'x-total-chunks': '$totalChunks',
          'x-parent-id': '',
          'x-relative-path': normalizedPath,
          'x-mime-type': compressed
              ? 'application/x-compressed'
              : 'application/octet-stream',
          'x-total-size': '$fileSize',
          'x-compressed': compressed ? 'true' : 'false',
        },
        body: chunk,
      );

      if (response.statusCode >= 400) {
        throw Exception('Chunk $i failed: ${response.body}');
      }
    }
  }

  /// Download a file from server, with optional local compression
  Future<void> _downloadFile(String relativePath, DateTime serverModified) async {
    final server = await _serverUrl();
    final headers = await _headers();

    final response = await http.get(
      Uri.parse(
        '$server/api/sync/download?path=${Uri.encodeComponent(relativePath)}',
      ),
      headers: headers,
    );

    if (response.statusCode != 200) {
      throw Exception('Download failed: ${response.statusCode}');
    }

    Uint8List fileBytes = response.bodyBytes;

    // If configured to compress locally, compress the downloaded file
    if (config.shouldCompressLocally(relativePath) &&
        !CompressionService.isAlreadyCompressed(relativePath)) {
      final originalSize = fileBytes.length;
      fileBytes = CompressionService.compress(fileBytes);
      onLog?.call(
        '  local compress ${_formatSize(originalSize)} \u2192 ${_formatSize(fileBytes.length)}',
      );
    }

    final localPath = p.join(_syncFolder!, relativePath);
    final dir = Directory(p.dirname(localPath));
    if (!dir.existsSync()) dir.createSync(recursive: true);

    final file = File(localPath);

    // If compressed locally, save with .lz extension marker
    if (config.shouldCompressLocally(relativePath) &&
        !CompressionService.isAlreadyCompressed(relativePath)) {
      file.writeAsBytesSync(fileBytes);
      File('$localPath.lightning-compressed').writeAsStringSync('true');
    } else {
      file.writeAsBytesSync(fileBytes);
    }

    // Set the file's last-modified time to match the server's timestamp
    // so the next sync won't see it as "newer" and re-upload/re-download
    try {
      await file.setLastModified(serverModified);
    } catch (_) {
      // Some filesystems may not support this — not fatal
    }
  }

  String _formatSize(int bytes) {
    if (bytes < 1024) return '${bytes}B';
    if (bytes < 1048576) return '${(bytes / 1024).toStringAsFixed(1)}KB';
    if (bytes < 1073741824) return '${(bytes / 1048576).toStringAsFixed(1)}MB';
    return '${(bytes / 1073741824).toStringAsFixed(2)}GB';
  }
}

class FileInfo {
  final String path;
  final int size;
  final DateTime modified;
  final bool isDirectory;

  FileInfo({
    required this.path,
    required this.size,
    required this.modified,
    required this.isDirectory,
  });
}

class SyncResult {
  final int uploaded;
  final int downloaded;
  final int deleted;
  final List<String> errors;

  SyncResult({
    required this.uploaded,
    required this.downloaded,
    required this.deleted,
    required this.errors,
  });

  bool get hasErrors => errors.isNotEmpty;
}
