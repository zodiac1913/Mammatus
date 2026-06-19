import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;

enum SyncMode {
  dontSync, // Excluded from sync
  sync, // Normal sync, no compression
  compressServer, // Client stores full, server stores compressed
  compressClient, // Server stores full, client stores compressed
  compressBoth, // Both sides store compressed
}

extension SyncModeLabel on SyncMode {
  String get label {
    switch (this) {
      case SyncMode.dontSync:
        return "Don't Sync";
      case SyncMode.sync:
        return "Sync";
      case SyncMode.compressServer:
        return "Sync (Compress Server)";
      case SyncMode.compressClient:
        return "Sync (Compress Client)";
      case SyncMode.compressBoth:
        return "Sync (Compress Both)";
    }
  }

  IconData get icon {
    switch (this) {
      case SyncMode.dontSync:
        return Icons.block;
      case SyncMode.sync:
        return Icons.sync;
      case SyncMode.compressServer:
        return Icons.cloud;
      case SyncMode.compressClient:
        return Icons.phone_android;
      case SyncMode.compressBoth:
        return Icons.compress;
    }
  }
}

class SyncConfig {
  /// Map of relative path -> sync mode
  final Map<String, SyncMode> _rules = {};

  SyncMode getModeForPath(String relativePath) {
    // Check exact match
    if (_rules.containsKey(relativePath)) {
      return _rules[relativePath]!;
    }

    // Inherit from parent folders
    final parts = relativePath.split('/');
    for (int i = parts.length - 1; i >= 0; i--) {
      final parentPath = parts.sublist(0, i).join('/');
      if (parentPath.isNotEmpty && _rules.containsKey(parentPath)) {
        return _rules[parentPath]!;
      }
    }

    return SyncMode.sync; // Default
  }

  void setMode(String relativePath, SyncMode mode) {
    if (mode == SyncMode.sync) {
      _rules.remove(relativePath); // Default doesn't need storage
    } else {
      _rules[relativePath] = mode;
    }
  }

  List<MapEntry<String, SyncMode>> get allRules =>
      _rules.entries.toList()..sort((a, b) => a.key.compareTo(b.key));

  bool shouldSync(String relativePath) {
    return getModeForPath(relativePath) != SyncMode.dontSync;
  }

  bool shouldCompressForUpload(String relativePath) {
    final mode = getModeForPath(relativePath);
    return mode == SyncMode.compressServer || mode == SyncMode.compressBoth;
  }

  bool shouldCompressLocally(String relativePath) {
    final mode = getModeForPath(relativePath);
    return mode == SyncMode.compressClient || mode == SyncMode.compressBoth;
  }

  /// Save config to JSON in sync folder
  Future<void> save(String syncFolder) async {
    final configFile = File(p.join(syncFolder, '.lightning-config.json'));
    final data = <String, String>{};
    for (final entry in _rules.entries) {
      data[entry.key] = entry.value.name;
    }
    await configFile.writeAsString(
      const JsonEncoder.withIndent('  ').convert(data),
    );
  }

  /// Load config from sync folder
  Future<void> load(String syncFolder) async {
    final configFile = File(p.join(syncFolder, '.lightning-config.json'));
    if (!configFile.existsSync()) return;

    try {
      final content = await configFile.readAsString();
      final data = jsonDecode(content) as Map<String, dynamic>;
      _rules.clear();
      for (final entry in data.entries) {
        final mode = SyncMode.values.firstWhere(
          (m) => m.name == entry.value,
          orElse: () => SyncMode.sync,
        );
        if (mode != SyncMode.sync) {
          _rules[entry.key] = mode;
        }
      }
    } catch (e) {
      // Ignore corrupt config
    }
  }
}
