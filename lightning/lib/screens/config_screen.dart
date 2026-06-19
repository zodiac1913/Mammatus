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
  String _currentPath = '';
  final List<String> _breadcrumb = [];

  @override
  void initState() {
    super.initState();
    _loadEntries();
  }

  void _loadEntries() {
    final folder = widget.syncService.syncFolder;
    if (folder == null) return;

    final fullPath = _currentPath.isEmpty
        ? folder
        : p.join(folder, _currentPath);
    final dir = Directory(fullPath);

    if (!dir.existsSync()) {
      dir.createSync(recursive: true);
    }

    final entries = <_FileEntry>[];

    for (final entity in dir.listSync()) {
      final name = p.basename(entity.path);
      if (name.startsWith('.')) continue; // Skip hidden

      final relativePath = _currentPath.isEmpty ? name : '$_currentPath/$name';
      final mode = widget.syncService.config.getModeForPath(relativePath);

      entries.add(
        _FileEntry(
          name: name,
          relativePath: relativePath,
          isDirectory: entity is Directory,
          size: entity is File ? entity.lengthSync() : 0,
          mode: mode,
        ),
      );
    }

    // Sort: folders first, then by name
    entries.sort((a, b) {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      return a.name.compareTo(b.name);
    });

    setState(() => _entries = entries);
  }

  void _navigateInto(String folderName) {
    _breadcrumb.add(folderName);
    _currentPath = _breadcrumb.join('/');
    _loadEntries();
  }

  void _navigateUp() {
    if (_breadcrumb.isEmpty) return;
    _breadcrumb.removeLast();
    _currentPath = _breadcrumb.join('/');
    _loadEntries();
  }

  void _navigateToBreadcrumb(int index) {
    _breadcrumb.removeRange(index + 1, _breadcrumb.length);
    _currentPath = _breadcrumb.join('/');
    _loadEntries();
  }

  Future<void> _setMode(_FileEntry entry, SyncMode mode) async {
    widget.syncService.config.setMode(entry.relativePath, mode);
    await widget.syncService.config.save(widget.syncService.syncFolder!);
    _loadEntries();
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
      ),
      body: Column(
        children: [
          // Breadcrumb
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            color: const Color(0xFF1a1a1a),
            child: Row(
              children: [
                InkWell(
                  onTap: () {
                    _breadcrumb.clear();
                    _currentPath = '';
                    _loadEntries();
                  },
                  child: const Text(
                    'Root',
                    style: TextStyle(color: Colors.blue),
                  ),
                ),
                for (int i = 0; i < _breadcrumb.length; i++) ...[
                  const Text(' / ', style: TextStyle(color: Colors.grey)),
                  InkWell(
                    onTap: () => _navigateToBreadcrumb(i),
                    child: Text(
                      _breadcrumb[i],
                      style: const TextStyle(color: Colors.blue),
                    ),
                  ),
                ],
              ],
            ),
          ),

          // File list
          Expanded(
            child: _entries.isEmpty
                ? const Center(
                    child: Text(
                      'Empty folder',
                      style: TextStyle(color: Colors.grey),
                    ),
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
          decoration: entry.mode == SyncMode.dontSync
              ? TextDecoration.lineThrough
              : null,
        ),
      ),
      subtitle: !entry.isDirectory && entry.size > 0
          ? Text(
              _formatSize(entry.size),
              style: const TextStyle(fontSize: 11, color: Colors.grey),
            )
          : null,
      trailing: PopupMenuButton<SyncMode>(
        initialValue: entry.mode,
        onSelected: (mode) => _setMode(entry, mode),
        itemBuilder: (_) => SyncMode.values
            .map(
              (mode) => PopupMenuItem(
                value: mode,
                child: Row(
                  children: [
                    Icon(mode.icon, size: 18, color: _getModeColor(mode)),
                    const SizedBox(width: 8),
                    Text(mode.label),
                  ],
                ),
              ),
            )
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
              Text(
                entry.mode.label,
                style: TextStyle(fontSize: 11, color: modeColor),
              ),
              const Icon(Icons.arrow_drop_down, size: 16),
            ],
          ),
        ),
      ),
      onTap: entry.isDirectory ? () => _navigateInto(entry.name) : null,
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
