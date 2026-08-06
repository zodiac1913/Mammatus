import 'dart:io';
import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;
import '../models/sync_config.dart';
import '../services/sync_service.dart';

class ConfigScreen extends StatefulWidget {
  final SyncService syncService;

  const ConfigScreen({super.key, required this.syncService});

  @override
  State<ConfigScreen> createState() => _ConfigScreenState();
}

class _ConfigScreenState extends State<ConfigScreen> {
  List<_FileEntry> _entries = [];
  bool _loading = true;
  bool _showServerFolders = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadServerFolders();
  }

  /// Fetch folder list from the server so users can pick what to sync
  /// BEFORE downloading anything
  Future<void> _loadServerFolders() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final serverFiles = await widget.syncService.getServerState();
      final entries = <_FileEntry>[];

      for (final f in serverFiles) {
        final path = f['path'] as String;
        final isDir = f['is_directory'] == true;
        final size = f['size'] is int ? f['size'] as int : int.tryParse(f['size'].toString()) ?? 0;

        // Only show top-level items (no slash in path) for the main view
        if (!path.contains('/')) {
          final mode = widget.syncService.config.getModeForPath(path);
          entries.add(_FileEntry(
            name: path,
            relativePath: path,
            isDirectory: isDir,
            size: size,
            mode: mode,
          ));
        }
      }

      // Sort: folders first, then by name
      entries.sort((a, b) {
        if (a.isDirectory && !b.isDirectory) return -1;
        if (!a.isDirectory && b.isDirectory) return 1;
        return a.name.compareTo(b.name);
      });

      setState(() {
        _entries = entries;
        _loading = false;
      });
    } catch (e) {
      setState(() {
        _error = e.toString();
        _loading = false;
      });
      // Fall back to local file listing
      _loadLocalEntries();
    }
  }

  /// Fall back to showing local files if server is unreachable
  void _loadLocalEntries() {
    final folder = widget.syncService.syncFolder;
    if (folder == null) return;

    final dir = Directory(folder);
    if (!dir.existsSync()) {
      dir.createSync(recursive: true);
    }

    final entries = <_FileEntry>[];

    for (final entity in dir.listSync()) {
      final name = p.basename(entity.path);
      if (name.startsWith('.')) continue;

      final mode = widget.syncService.config.getModeForPath(name);
      entries.add(_FileEntry(
        name: name,
        relativePath: name,
        isDirectory: entity is Directory,
        size: entity is File ? entity.lengthSync() : 0,
        mode: mode,
      ));
    }

    entries.sort((a, b) {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      return a.name.compareTo(b.name);
    });

    setState(() {
      _entries = entries;
      _showServerFolders = false;
    });
  }

  Future<void> _setMode(_FileEntry entry, SyncMode mode) async {
    widget.syncService.config.setMode(entry.relativePath, mode);
    if (widget.syncService.syncFolder != null) {
      await widget.syncService.config.save(widget.syncService.syncFolder!);
    }
    setState(() {
      final index = _entries.indexWhere((e) => e.relativePath == entry.relativePath);
      if (index >= 0) {
        _entries[index] = _FileEntry(
          name: entry.name,
          relativePath: entry.relativePath,
          isDirectory: entry.isDirectory,
          size: entry.size,
          mode: mode,
        );
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Sync Configuration'),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () => Navigator.of(context).pop(),
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh),
            onPressed: _loadServerFolders,
            tooltip: 'Refresh from server',
          ),
        ],
      ),
      body: Column(
        children: [
          // Info bar
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            color: const Color(0xFF1a1a1a),
            child: Row(
              children: [
                Icon(
                  _showServerFolders ? Icons.cloud : Icons.folder,
                  size: 16,
                  color: Colors.grey,
                ),
                const SizedBox(width: 8),
                Text(
                  _showServerFolders
                      ? 'Showing server folders — choose what to sync'
                      : 'Showing local files',
                  style: const TextStyle(fontSize: 12, color: Colors.grey),
                ),
              ],
            ),
          ),

          // Main content
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null && _entries.isEmpty
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Icon(Icons.cloud_off, size: 48, color: Colors.grey),
                              const SizedBox(height: 12),
                              Text('Could not load server folders',
                                  style: TextStyle(color: Colors.grey.shade400)),
                              const SizedBox(height: 8),
                              Text(_error!, style: const TextStyle(fontSize: 11, color: Colors.red)),
                              const SizedBox(height: 16),
                              ElevatedButton(
                                onPressed: _loadServerFolders,
                                child: const Text('Retry'),
                              ),
                            ],
                          ),
                        ),
                      )
                    : _entries.isEmpty
                        ? const Center(
                            child: Text('No files found', style: TextStyle(color: Colors.grey)),
                          )
                        : ListView.builder(
                            itemCount: _entries.length,
                            itemBuilder: (context, index) {
                              final entry = _entries[index];
                              return _buildFileRow(entry);
                            },
                          ),
          ),

          // Legend
          Container(
            padding: const EdgeInsets.all(12),
            color: const Color(0xFF1a1a1a),
            child: const Wrap(
              spacing: 16,
              runSpacing: 4,
              children: [
                _LegendItem(color: Colors.grey, label: "Don't Sync"),
                _LegendItem(color: Colors.green, label: "Sync"),
                _LegendItem(color: Colors.orange, label: "Compress Server"),
                _LegendItem(color: Colors.purple, label: "Compress Client"),
                _LegendItem(color: Colors.red, label: "Compress Both"),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildFileRow(_FileEntry entry) {
    final modeColor = _getModeColor(entry.mode);

    return ListTile(
      leading: Icon(
        entry.isDirectory ? Icons.folder : Icons.insert_drive_file,
        color: entry.mode == SyncMode.dontSync ? Colors.grey : Colors.white70,
      ),
      title: Text(
        entry.name,
        style: TextStyle(
          color: entry.mode == SyncMode.dontSync ? Colors.grey : Colors.white,
          decoration: entry.mode == SyncMode.dontSync ? TextDecoration.lineThrough : null,
        ),
      ),
      subtitle: !entry.isDirectory && entry.size > 0
          ? Text(_formatSize(entry.size), style: const TextStyle(fontSize: 11, color: Colors.grey))
          : null,
      trailing: PopupMenuButton<SyncMode>(
        initialValue: entry.mode,
        onSelected: (mode) => _setMode(entry, mode),
        itemBuilder: (_) => SyncMode.values
            .map((mode) => PopupMenuItem(
                  value: mode,
                  child: Row(
                    children: [
                      Icon(mode.icon, size: 18, color: _getModeColor(mode)),
                      const SizedBox(width: 8),
                      Text(mode.label),
                    ],
                  ),
                ))
            .toList(),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            border: Border.all(color: modeColor.withAlpha(128)),
            borderRadius: BorderRadius.circular(4),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(entry.mode.icon, size: 14, color: modeColor),
              const SizedBox(width: 4),
              Text(entry.mode.label, style: TextStyle(fontSize: 11, color: modeColor)),
              const Icon(Icons.arrow_drop_down, size: 16),
            ],
          ),
        ),
      ),
    );
  }

  Color _getModeColor(SyncMode mode) {
    switch (mode) {
      case SyncMode.dontSync:
        return Colors.grey;
      case SyncMode.sync:
        return Colors.green;
      case SyncMode.compressServer:
        return Colors.orange;
      case SyncMode.compressClient:
        return Colors.purple;
      case SyncMode.compressBoth:
        return Colors.red;
    }
  }

  String _formatSize(int bytes) {
    if (bytes < 1024) return '${bytes}B';
    if (bytes < 1048576) return '${(bytes / 1024).toStringAsFixed(1)}KB';
    if (bytes < 1073741824) return '${(bytes / 1048576).toStringAsFixed(1)}MB';
    return '${(bytes / 1073741824).toStringAsFixed(2)}GB';
  }
}

class _FileEntry {
  final String name;
  final String relativePath;
  final bool isDirectory;
  final int size;
  final SyncMode mode;

  _FileEntry({
    required this.name,
    required this.relativePath,
    required this.isDirectory,
    required this.size,
    required this.mode,
  });
}

class _LegendItem extends StatelessWidget {
  final Color color;
  final String label;

  const _LegendItem({required this.color, required this.label});

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 10,
          height: 10,
          decoration: BoxDecoration(color: color, shape: BoxShape.circle),
        ),
        const SizedBox(width: 4),
        Text(label, style: TextStyle(fontSize: 11, color: color)),
      ],
    );
  }
}
