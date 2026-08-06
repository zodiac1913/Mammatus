import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:file_picker/file_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:permission_handler/permission_handler.dart';
import '../services/auth_service.dart';
import '../services/sync_service.dart';
import 'login_screen.dart';
import 'config_screen.dart';

class SyncScreen extends StatefulWidget {
  const SyncScreen({super.key});

  @override
  State<SyncScreen> createState() => _SyncScreenState();
}

class _SyncScreenState extends State<SyncScreen> {
  final SyncService _sync = SyncService();
  final AuthService _auth = AuthService();
  String _status = 'Ready';
  String? _syncFolder;
  String? _username;
  String? _serverUrl;
  final List<String> _logs = [];
  Timer? _autoSyncTimer;
  bool _autoSync = false;
  bool _settingsExpanded = false;
  bool _syncing = false;

  @override
  void initState() {
    super.initState();
    _loadSettings();
    _sync.onStatusChange = (s) => setState(() => _status = s);
    _sync.onLog = (msg) => setState(() {
      _logs.insert(0, '${DateTime.now().toString().substring(11, 19)} $msg');
      if (_logs.length > 200) _logs.removeLast();
    });
  }

  @override
  void dispose() {
    _autoSyncTimer?.cancel();
    super.dispose();
  }

  Future<void> _loadSettings() async {
    final prefs = await SharedPreferences.getInstance();
    final folder = prefs.getString('sync_folder');
    final username = await _auth.username;
    final server = await _auth.serverUrl;
    final autoSync = prefs.getBool('auto_sync') ?? false;

    setState(() {
      _syncFolder = folder;
      _username = username;
      _serverUrl = server;
      _autoSync = autoSync;
      // Show settings if no folder configured yet
      _settingsExpanded = folder == null;
    });

    if (folder != null) {
      await _sync.setSyncFolder(folder);
    }

    if (autoSync && folder != null) {
      _startAutoSync();
    }
  }

  void _startAutoSync() {
    _autoSyncTimer?.cancel();
    _autoSyncTimer = Timer.periodic(
      const Duration(minutes: 5),
      (_) => _doSync(),
    );
  }

  void _stopAutoSync() {
    _autoSyncTimer?.cancel();
    _autoSyncTimer = null;
  }

  Future<void> _doSync() async {
    if (_syncFolder == null || _syncing) return;
    setState(() => _syncing = true);
    final result = await _sync.sync();
    setState(() {
      _syncing = false;
      if (result.hasErrors) {
        _status = 'Completed with ${result.errors.length} error(s)';
        for (final err in result.errors) {
          _logs.insert(0, '${DateTime.now().toString().substring(11, 19)} \u274C $err');
        }
      } else {
        _status = '\u2713 Done: ${result.uploaded}\u2191 ${result.downloaded}\u2193';
      }
    });
  }

  Future<void> _chooseSyncFolder() async {
    String? syncDir;

    if (Platform.isAndroid) {
      // Request storage permission
      final status = await Permission.manageExternalStorage.request();
      if (!status.isGranted) {
        final fallback = await Permission.storage.request();
        if (!fallback.isGranted) {
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('Storage permission required')),
            );
          }
          return;
        }
      }
      // Default to Documents/Mammatus on Android
      syncDir = '/storage/emulated/0/Documents/Mammatus';
    } else if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) {
      // Desktop: native folder picker
      final result = await FilePicker.platform.getDirectoryPath(
        dialogTitle: 'Choose Sync Folder',
      );
      if (result == null) return;
      syncDir = result;
    } else {
      syncDir = '/storage/emulated/0/Documents/Mammatus';
    }

    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('sync_folder', syncDir);

    await Directory(syncDir).create(recursive: true);

    setState(() {
      _syncFolder = syncDir;
      _settingsExpanded = false;
    });
    await _sync.setSyncFolder(syncDir);
  }

  Future<void> _toggleAutoSync(bool value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('auto_sync', value);

    setState(() => _autoSync = value);

    if (value) {
      _startAutoSync();
    } else {
      _stopAutoSync();
    }
  }

  Future<void> _logout() async {
    _stopAutoSync();
    await _auth.logout();
    if (mounted) {
      Navigator.of(context).pushReplacement(
        MaterialPageRoute(
          builder: (_) => LoginScreen(
            onLogin: () {
              Navigator.of(context).pushReplacement(
                MaterialPageRoute(builder: (_) => const SyncScreen()),
              );
            },
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Row(
          children: [
            Icon(Icons.bolt, color: Colors.amber, size: 24),
            SizedBox(width: 8),
            Text('Lightning', style: TextStyle(fontWeight: FontWeight.bold)),
          ],
        ),
        actions: [
          if (_syncFolder != null)
            IconButton(
              icon: const Icon(Icons.tune),
              onPressed: () {
                Navigator.of(context).push(
                  MaterialPageRoute(
                    builder: (_) => ConfigScreen(syncService: _sync),
                  ),
                );
              },
              tooltip: 'Sync Rules',
            ),
          PopupMenuButton(
            itemBuilder: (_) => [
              const PopupMenuItem(value: 'logout', child: Text('Logout')),
            ],
            onSelected: (v) {
              if (v == 'logout') _logout();
            },
          ),
        ],
      ),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            // Status card
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Row(
                  children: [
                    Container(
                      width: 10,
                      height: 10,
                      decoration: BoxDecoration(
                        color: _syncing ? Colors.orange : Colors.green,
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            _username ?? '',
                            style: const TextStyle(fontWeight: FontWeight.bold),
                          ),
                          Text(
                            _serverUrl ?? '',
                            style: TextStyle(color: Colors.grey.shade600, fontSize: 12),
                          ),
                        ],
                      ),
                    ),
                    Text(
                      _status,
                      style: TextStyle(color: Colors.grey.shade400, fontSize: 13),
                    ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 12),

            // Sync button
            SizedBox(
              width: double.infinity,
              height: 48,
              child: ElevatedButton.icon(
                onPressed: _syncing || _syncFolder == null ? null : _doSync,
                icon: _syncing
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                      )
                    : const Icon(Icons.sync),
                label: Text(_syncing ? 'Syncing...' : 'Sync Now'),
              ),
            ),

            const SizedBox(height: 12),

            // Collapsible Settings
            Card(
              child: Theme(
                data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
                child: ExpansionTile(
                  initiallyExpanded: _settingsExpanded,
                  onExpansionChanged: (v) => setState(() => _settingsExpanded = v),
                  leading: const Icon(Icons.settings, size: 20),
                  title: const Text('Settings', style: TextStyle(fontSize: 14)),
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          // Sync folder
                          Row(
                            children: [
                              const Icon(Icons.folder_outlined, size: 18, color: Colors.grey),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  _syncFolder ?? 'No folder selected',
                                  style: TextStyle(
                                    fontSize: 12,
                                    color: _syncFolder != null ? Colors.grey.shade300 : Colors.orange,
                                  ),
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                              TextButton(
                                onPressed: _chooseSyncFolder,
                                child: Text(_syncFolder == null ? 'Choose' : 'Change'),
                              ),
                            ],
                          ),
                          const Divider(),
                          // Auto sync
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('Auto-sync every 5 minutes', style: TextStyle(fontSize: 13)),
                            value: _autoSync,
                            onChanged: _toggleAutoSync,
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 12),

            // Activity Log
            Expanded(
              child: Card(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
                      child: Row(
                        children: [
                          const Icon(Icons.history, size: 18, color: Colors.grey),
                          const SizedBox(width: 8),
                          const Text('Activity', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w500)),
                          const Spacer(),
                          if (_logs.isNotEmpty)
                            TextButton(
                              onPressed: () => setState(() => _logs.clear()),
                              child: const Text('Clear', style: TextStyle(fontSize: 12)),
                            ),
                        ],
                      ),
                    ),
                    const Divider(height: 1),
                    Expanded(
                      child: _logs.isEmpty
                          ? Center(
                              child: Text('No activity yet', style: TextStyle(color: Colors.grey.shade600)),
                            )
                          : ListView.builder(
                              padding: const EdgeInsets.all(12),
                              itemCount: _logs.length,
                              itemBuilder: (_, i) => Padding(
                                padding: const EdgeInsets.only(bottom: 4),
                                child: Text(
                                  _logs[i],
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontFamily: 'monospace',
                                    color: _logs[i].contains('\u2191')
                                        ? Colors.green.shade300
                                        : _logs[i].contains('\u274C')
                                            ? Colors.red.shade300
                                            : Colors.blue.shade300,
                                  ),
                                ),
                              ),
                            ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
