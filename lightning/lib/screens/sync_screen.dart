import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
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
  String _status = 'Idle';
  String? _syncFolder;
  String? _username;
  String? _serverUrl;
  final List<String> _logs = [];
  Timer? _autoSyncTimer;
  bool _autoSync = false;

  @override
  void initState() {
    super.initState();
    _loadSettings();
    _sync.onStatusChange = (s) => setState(() => _status = s);
    _sync.onLog = (msg) => setState(() {
      _logs.insert(0, '${DateTime.now().toString().substring(11, 19)} $msg');
      if (_logs.length > 100) _logs.removeLast();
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
    if (_syncFolder == null) return;
    final result = await _sync.sync();
    setState(() {
      if (result.hasErrors) {
        _status = 'Completed with ${result.errors.length} error(s)';
      } else {
        _status = '✓ ${result.uploaded}↑ ${result.downloaded}↓';
      }
    });
  }

  Future<void> _chooseSyncFolder() async {
    // On mobile, use app documents directory
    // On desktop, ideally use a file picker — for now use documents
    final dir = await getApplicationDocumentsDirectory();
    final syncDir = '${dir.path}/MammatusSync';

    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('sync_folder', syncDir);

    // Create directory if it doesn't exist
    await Directory(syncDir).create(recursive: true);

    setState(() => _syncFolder = syncDir);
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
        title: const Text('⚡ Lightning'),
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
              tooltip: 'Sync Configuration',
            ),
          IconButton(
            icon: const Icon(Icons.logout),
            onPressed: _logout,
            tooltip: 'Logout',
          ),
        ],
      ),
      body: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // Connection info
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const Icon(Icons.cloud_done, color: Colors.green),
                        const SizedBox(width: 8),
                        Text(
                          'Connected as $_username',
                          style: const TextStyle(fontWeight: FontWeight.bold),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      _serverUrl ?? '',
                      style: TextStyle(
                        color: Colors.grey.shade500,
                        fontSize: 12,
                      ),
                    ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 16),

            // Sync folder
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Sync Folder',
                      style: TextStyle(fontWeight: FontWeight.bold),
                    ),
                    const SizedBox(height: 8),
                    if (_syncFolder != null)
                      Text(
                        _syncFolder!,
                        style: TextStyle(
                          color: Colors.grey.shade400,
                          fontSize: 13,
                        ),
                      )
                    else
                      const Text(
                        'Not set',
                        style: TextStyle(color: Colors.orange),
                      ),
                    const SizedBox(height: 8),
                    ElevatedButton.icon(
                      onPressed: _chooseSyncFolder,
                      icon: const Icon(Icons.folder),
                      label: Text(
                        _syncFolder == null ? 'Choose Folder' : 'Change Folder',
                      ),
                    ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 16),

            // Controls
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        const Text('Auto-sync every 5 min'),
                        Switch(value: _autoSync, onChanged: _toggleAutoSync),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: ElevatedButton.icon(
                            onPressed: _sync.isSyncing ? null : _doSync,
                            icon: const Icon(Icons.sync),
                            label: const Text('Sync Now'),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Icon(
                          _status.startsWith('✓')
                              ? Icons.check_circle
                              : Icons.info_outline,
                          size: 16,
                          color: _status.startsWith('✓')
                              ? Colors.green
                              : Colors.grey,
                        ),
                        const SizedBox(width: 8),
                        Text(
                          _status,
                          style: TextStyle(color: Colors.grey.shade400),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 16),

            // Logs
            const Text(
              'Activity Log',
              style: TextStyle(fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 8),
            Expanded(
              child: Container(
                decoration: BoxDecoration(
                  color: const Color(0xFF0a0a0a),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: Colors.grey.shade800),
                ),
                child: _logs.isEmpty
                    ? const Center(
                        child: Text(
                          'No activity yet',
                          style: TextStyle(color: Colors.grey),
                        ),
                      )
                    : ListView.builder(
                        padding: const EdgeInsets.all(12),
                        itemCount: _logs.length,
                        itemBuilder: (_, i) => Padding(
                          padding: const EdgeInsets.only(bottom: 4),
                          child: Text(
                            _logs[i],
                            style: TextStyle(
                              fontSize: 12,
                              fontFamily: 'monospace',
                              color: _logs[i].contains('↑')
                                  ? Colors.green.shade300
                                  : Colors.blue.shade300,
                            ),
                          ),
                        ),
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
