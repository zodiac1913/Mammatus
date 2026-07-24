// Generates a lightning bolt icon as PNG at various sizes.
// Uses raw PNG encoding (no external dependencies).
import 'dart:io';
import 'dart:typed_data';
import 'dart:math';

void main() {
  // Generate at multiple sizes
  final sizes = {
    'assets/icon/lightning_icon.png': 512,
    'assets/icon/lightning_icon_256.png': 256,
    'assets/icon/lightning_icon_128.png': 128,
    'assets/icon/lightning_icon_64.png': 64,
    'assets/icon/lightning_icon_48.png': 48,
    'assets/icon/lightning_icon_32.png': 32,
    'assets/icon/lightning_icon_16.png': 16,
  };

  for (final entry in sizes.entries) {
    final path = entry.key;
    final size = entry.value;
    final dir = Directory(path.substring(0, path.lastIndexOf('/')));
    if (!dir.existsSync()) dir.createSync(recursive: true);
    
    final pixels = _generateLightningIcon(size);
    final png = _encodePng(pixels, size, size);
    File(path).writeAsBytesSync(png);
    print('Generated $path (${size}x$size)');
  }
}

/// Generate RGBA pixel data for a lightning bolt icon
Uint8List _generateLightningIcon(int size) {
  final pixels = Uint8List(size * size * 4);
  final center = size / 2;
  final radius = size * 0.45;

  for (int y = 0; y < size; y++) {
    for (int x = 0; x < size; x++) {
      final idx = (y * size + x) * 4;
      final dx = x - center;
      final dy = y - center;
      final dist = sqrt(dx * dx + dy * dy);

      // Circle background with gradient
      if (dist <= radius) {
        // Dark blue/purple gradient background
        final t = dist / radius;
        final r = (20 + (10 * t)).round().clamp(0, 255);
        final g = (20 + (15 * t)).round().clamp(0, 255);
        final b = (40 + (30 * t)).round().clamp(0, 255);

        // Anti-alias edge
        double alpha = 1.0;
        if (dist > radius - 1.5) {
          alpha = (radius - dist) / 1.5;
          alpha = alpha.clamp(0.0, 1.0);
        }

        pixels[idx] = r;
        pixels[idx + 1] = g;
        pixels[idx + 2] = b;
        pixels[idx + 3] = (alpha * 255).round();
      }
    }
  }

  // Draw lightning bolt
  _drawLightningBolt(pixels, size);

  return pixels;
}

void _drawLightningBolt(Uint8List pixels, int size) {
  // Lightning bolt polygon points (normalized 0-1 coordinates)
  // Classic zigzag lightning shape
  final points = [
    [0.55, 0.12], // top
    [0.38, 0.48], // left notch
    [0.52, 0.48], // inner notch
    [0.35, 0.88], // bottom point
    [0.62, 0.52], // right notch
    [0.48, 0.52], // inner notch
    [0.65, 0.12], // back to top area
  ];

  // Scale to pixel coordinates
  final scaledPoints = points.map((p) => [p[0] * size, p[1] * size]).toList();

  // Fill the polygon with bright yellow/gold
  for (int y = 0; y < size; y++) {
    for (int x = 0; x < size; x++) {
      if (_pointInPolygon(x.toDouble(), y.toDouble(), scaledPoints)) {
        final idx = (y * size + x) * 4;
        // Only draw if we're within the circle
        final center = size / 2;
        final dx = x - center;
        final dy = y - center;
        final dist = sqrt(dx * dx + dy * dy);
        final radius = size * 0.45;

        if (dist <= radius) {
          // Lightning bolt color: bright amber/yellow with slight glow
          final distFromCenter = sqrt(
            pow(x - size * 0.5, 2) + pow(y - size * 0.5, 2)
          ) / size;
          
          // Core: bright white-yellow, edges: amber
          final t = (distFromCenter * 2).clamp(0.0, 1.0);
          pixels[idx] = (255 - (t * 30)).round().clamp(200, 255); // R
          pixels[idx + 1] = (220 - (t * 60)).round().clamp(160, 220); // G
          pixels[idx + 2] = (50 + (t * 10)).round().clamp(0, 80); // B
          pixels[idx + 3] = 255; // A
        }
      }
    }
  }

  // Add glow effect around the bolt
  _addGlow(pixels, size, scaledPoints);
}

void _addGlow(Uint8List pixels, int size, List<List<double>> polygon) {
  final center = size / 2;
  final radius = size * 0.45;
  final glowRadius = size * 0.04;

  for (int y = 0; y < size; y++) {
    for (int x = 0; x < size; x++) {
      final dx = x - center;
      final dy = y - center;
      final dist = sqrt(dx * dx + dy * dy);
      if (dist > radius) continue;

      if (!_pointInPolygon(x.toDouble(), y.toDouble(), polygon)) {
        // Check distance to polygon edge
        final edgeDist = _distToPolygon(x.toDouble(), y.toDouble(), polygon);
        if (edgeDist < glowRadius) {
          final idx = (y * size + x) * 4;
          final glowStrength = (1.0 - edgeDist / glowRadius);
          final gs = (glowStrength * glowStrength * 0.6).clamp(0.0, 1.0);
          
          // Blend glow color (amber) with existing
          final existR = pixels[idx];
          final existG = pixels[idx + 1];
          final existB = pixels[idx + 2];
          final existA = pixels[idx + 3];
          
          if (existA > 0) {
            pixels[idx] = (existR + (255 - existR) * gs).round().clamp(0, 255);
            pixels[idx + 1] = (existG + (180 - existG) * gs).round().clamp(0, 255);
            pixels[idx + 2] = (existB + (30 - existB) * gs * 0.3).round().clamp(0, 255);
          }
        }
      }
    }
  }
}

double _distToPolygon(double px, double py, List<List<double>> polygon) {
  double minDist = double.infinity;
  for (int i = 0; i < polygon.length; i++) {
    final j = (i + 1) % polygon.length;
    final d = _distToSegment(px, py, 
      polygon[i][0], polygon[i][1], 
      polygon[j][0], polygon[j][1]);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

double _distToSegment(double px, double py, double x1, double y1, double x2, double y2) {
  final dx = x2 - x1;
  final dy = y2 - y1;
  final lenSq = dx * dx + dy * dy;
  if (lenSq == 0) return sqrt(pow(px - x1, 2) + pow(py - y1, 2));
  
  var t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = t.clamp(0.0, 1.0);
  
  final nearX = x1 + t * dx;
  final nearY = y1 + t * dy;
  return sqrt(pow(px - nearX, 2) + pow(py - nearY, 2));
}

bool _pointInPolygon(double x, double y, List<List<double>> polygon) {
  bool inside = false;
  final n = polygon.length;
  for (int i = 0, j = n - 1; i < n; j = i++) {
    final xi = polygon[i][0], yi = polygon[i][1];
    final xj = polygon[j][0], yj = polygon[j][1];
    if ((yi > y) != (yj > y) &&
        x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/// Encode RGBA pixels as a PNG file
Uint8List _encodePng(Uint8List pixels, int width, int height) {
  final out = BytesBuilder();
  
  // PNG signature
  out.add([137, 80, 78, 71, 13, 10, 26, 10]);
  
  // IHDR chunk
  final ihdr = BytesBuilder();
  ihdr.add(_uint32(width));
  ihdr.add(_uint32(height));
  ihdr.addByte(8); // bit depth
  ihdr.addByte(6); // color type: RGBA
  ihdr.addByte(0); // compression
  ihdr.addByte(0); // filter
  ihdr.addByte(0); // interlace
  _writeChunk(out, 'IHDR', ihdr.toBytes());
  
  // IDAT chunk (image data)
  // Add filter byte (0 = None) before each row
  final raw = BytesBuilder();
  for (int y = 0; y < height; y++) {
    raw.addByte(0); // filter: none
    raw.add(pixels.sublist(y * width * 4, (y + 1) * width * 4));
  }
  
  final compressed = zlib.encode(raw.toBytes());
  _writeChunk(out, 'IDAT', Uint8List.fromList(compressed));
  
  // IEND chunk
  _writeChunk(out, 'IEND', Uint8List(0));
  
  return out.toBytes();
}

void _writeChunk(BytesBuilder out, String type, Uint8List data) {
  out.add(_uint32(data.length));
  final typeBytes = type.codeUnits;
  out.add(typeBytes);
  out.add(data);
  
  // CRC32 over type + data
  final crcData = BytesBuilder();
  crcData.add(typeBytes);
  crcData.add(data);
  out.add(_uint32(_crc32(crcData.toBytes())));
}

Uint8List _uint32(int value) {
  return Uint8List(4)
    ..[0] = (value >> 24) & 0xFF
    ..[1] = (value >> 16) & 0xFF
    ..[2] = (value >> 8) & 0xFF
    ..[3] = value & 0xFF;
}

int _crc32(Uint8List data) {
  var crc = 0xFFFFFFFF;
  for (final byte in data) {
    crc ^= byte;
    for (int i = 0; i < 8; i++) {
      if (crc & 1 != 0) {
        crc = (crc >> 1) ^ 0xEDB88320;
      } else {
        crc >>= 1;
      }
    }
  }
  return crc ^ 0xFFFFFFFF;
}
