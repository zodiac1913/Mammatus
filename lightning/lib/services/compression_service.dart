import 'dart:io';
import 'dart:typed_data';
import 'package:path/path.dart' as p;

/// Compression service using gzip (built-in) with max compression level.
/// For LZMA2/7z we'd need a native library — using ZLib level 9 for now
/// which is the best pure-Dart compression available.
/// TODO: Add native 7z/LZMA2 via FFI for true max compression.
class CompressionService {
  /// Compress file contents using maximum gzip compression
  static Uint8List compress(Uint8List data) {
    final codec = ZLibCodec(level: 9); // Max compression
    return Uint8List.fromList(codec.encode(data));
  }

  /// Decompress gzip-compressed data
  static Uint8List decompress(Uint8List data) {
    final codec = ZLibCodec();
    return Uint8List.fromList(codec.decode(data));
  }

  /// Compress a file and return compressed bytes
  static Future<Uint8List> compressFile(File file) async {
    final bytes = await file.readAsBytes();
    return compress(bytes);
  }

  /// Get compression ratio (compressed / original)
  static double ratio(int originalSize, int compressedSize) {
    if (originalSize == 0) return 1.0;
    return compressedSize / originalSize;
  }

  /// Check if a file is already compressed (no point compressing again)
  static bool isAlreadyCompressed(String filename) {
    final ext = p.extension(filename).toLowerCase();
    const compressedExts = [
      '.zip',
      '.7z',
      '.gz',
      '.bz2',
      '.xz',
      '.rar',
      '.jpg',
      '.jpeg',
      '.png',
      '.gif',
      '.webp',
      '.mp3',
      '.mp4',
      '.mkv',
      '.avi',
      '.mov',
      '.ogg',
      '.flac',
      '.aac',
      '.m4a',
      '.wma',
    ];
    return compressedExts.contains(ext);
  }
}
