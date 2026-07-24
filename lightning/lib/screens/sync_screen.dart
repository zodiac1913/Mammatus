import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:file_picker/file_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:tray_manager/tray_manager.dart';
import 'package:window_manager/window_manager.dart';
import '../services/auth_service.dart';
import '../services/sync_service.dart';
import '../services/file_watcher_service.dart';
import 'login_screen.dart';
import 'config_screen.dart';

class SyncScreen extends StatefulWidget {
  const SyncScreen({super.key});

  @override
  State<SyncScreen> createState() => _SyncScreenState();
}

class _SyncScreenState extends State<SyncScreen> with TrayListener, WindowListener {
  final SyncService _sync = SyncService();
  final AuthService _auth = AuthService();
  late final FileWatcherService _fileWatcher;
  String _status = 'Idle';
  String? _syncFolder;
  String? _username;
  String? _serverUrl;
  final List<String> _logs = [];
  Timer? _autoSyncTimer;
  bool _autoSync = false;
  bool _minimizeToTray = true;
  bool _watchFiles = true;

  @override
  void initState() {
    super.initState();

    _fileWatcher = FileWatcherService(
      onChanged: () {
        if (_watchFiles) {
          _doSync();
        }
      },
    );

    _loadSettings();
    _sync.onStatusChange = (s) => setState(() => _status = s);
    _sync.onLog = (msg) => setState(() {
      _logs.insert(0, '${DateTime.now().toString().substring(11, 19)} $msg');
      if (_logs.length > 100) _logs.removeLast();
    });

    if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) {
      trayManager.addListener(this);
      windowManager.addListener(this);
      _initSystemTray();
    }
  }

  @override
  void dispose() {
    _autoSyncTimer?.cancel();
    _fileWatcher.stop();
    if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) {
      trayManager.removeListener(this);
      windowManager.removeListener(this);
    }
    super.dispose();
  }

  Future<void> _initSystemTray() async {
    // tray_manager needs an absolute path to the icon file
    String iconPath;
    if (Platform.isWindows) {
      // On Windows, resolve relative to the executable's directory
      final exeDir = File(Platform.resolvedExecutable).parent.path;
      iconPath = '$exeDir\\data\\flutter_assets\\assets\\icon\\lightning.png';
    } else {
      // On Linux, resolve relative to executable's directory
      final exeDir = File(Platform.resolvedExecutable).parent.path;
      iconPath = '$exeDir/data/flutter_assets/assets/icon/lightning.png';
    }

    await trayManager.setIcon(iconPath);
    await trayManager.setToolTip('⚡ Lightning - Mammatus Sync');

    final menu = Menu(items: [
      MenuItem(key: 'show', label: 'Show Lightning'),
      MenuItem(key: 'sync_now', label: 'Sync Now'),
      MenuItem.separator(),
      MenuItem(key: 'quit', label: 'Quit'),
    ]);
    await trayManager.setContextMenu(menu);
  }

  @override
  void onTrayIconMouseDown() {
    windowManager.show();
    windowManager.focus();
  }

  @override
  void onTrayIconRightMouseDown() {
    trayManager.popUpContextMenu();
  }

  @override
  void onTrayMenuItemClick(MenuItem menuItem) {
    switch (menuItem.key) {
      case 'show':
        windowManager.show();
        windowManager.focus();
        break;
      case 'sync_now':
        _doSync();
        break;
      case 'quit':
        windowManager.destroy();
        break;
    }
  }

  @override
  void onWindowClose() async {
    if (_minimizeToTray) {
      await windowManager.hide();
    } else {
      await windowManager.destroy();
    }
  }

  Future<void> _loadSettings() async {
    final prefs = await SharedPreferences.getInstance();
    final folder = prefs.getString('sync_folder');
    final username = await _auth.username;
    final server = await _auth.serverUrl;
    final autoSync = prefs.getBool('auto_sync') ?? false;
    final minimizeToTray = prefs.getBool('minimize_to_tray') ?? true;
    final watchFiles = prefs.getBool('watch_files') ?? true;

    setState(() {
      _syncFolder = folder;
      _username = username;
      _serverUrl = server;
      _autoSync = autoSync;
      _minimizeToTray = minimizeToTray;
      _watchFiles = watchFiles;
    });

    if (folder != null) {
      await _sync.setSyncFolder(folder);
      if (watchFiles && (Platform.isWindows || Platform.isLinux || Platform.isMacOS)) {
        _fileWatcher.watch(folder);
      }
    }

    if (autoSync && folder != null) {
      _startAutoSync();
    }

    // On desktop, prevent default close to allow minimize-to-tray
    if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) {
      await windowManager.setPreventClose(true);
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
    String? syncDir;

    if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) {
      // Desktop: use native file picker dialog
      final result = await FilePicker.platform.getDirectoryPath(
        dialogTitle: 'Choose Sync Folder',
      );
      if (result == null) return; // User cancelled
      syncDir = result;
    } else {
      // Mobile: use app documents directory
      final dir = await getApplicationDocumentsDirectory();
      syncDir = '${dir.path}/MammatusSync';
    }

    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('sync_folder', syncDir);

    // Create directory if it doesn't exist
    await Directory(syncDir).create(recursive: true);

    setState(() => _syncFolder = syncDir);
    await _sync.setSyncFolder(syncDir);

    // Start watching on desktop
    if (_watchFiles && (Platform.isWindows || Platform.isLinux || Platform.isMacOS)) {
      _fileWatcher.watch(syncDir);
    }
  }

  Future<void> _toggleWatchFiles(bool value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('watch_files', value);
    setState(() => _watchFiles = value);

    if (value && _syncFolder != null) {
      _fileWatcher.watch(_syncFolder!);
    } else {
      _fileWatcher.stop();
    }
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

  Future<void> _toggleMinimizeToTray(bool value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('minimize_to_tray', value);
    setState(() => _minimizeToTray = value);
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
                    if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) ...[
                      const Divider(height: 16),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text('Minimize to tray on close'),
                          Switch(value: _minimizeToTray, onChanged: _toggleMinimizeToTray),
                        ],
                      ),
                      const Divider(height: 16),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text('Sync on file changes'),
                          Switch(value: _watchFiles, onChanged: _toggleWatchFiles),
                        ],
                      ),
                    ],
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
