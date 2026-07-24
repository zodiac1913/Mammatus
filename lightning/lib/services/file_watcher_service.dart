import 'dart:async';
import 'dart:io';
import 'package:watcher/watcher.dart';

/// Watches the sync folder for changes and triggers sync after a debounce period.
/// On Windows this uses ReadDirectoryChangesW under the hood via the watcher package.
class FileWatcherService {
  DirectoryWatcher? _watcher;
  StreamSubscription? _subscription;
  Timer? _debounceTimer;
  final Duration debounce;
  final Function() onChanged;

  FileWatcherService({
    required this.onChanged,
    this.debounce = const Duration(seconds: 3),
  });

  void watch(String folderPath) {
    stop();

    final dir = Directory(folderPath);
    if (!dir.existsSync()) return;

    _watcher = DirectoryWatcher(folderPath);
    _subscription = _watcher!.events.listen((event) {
      // Skip hidden files and .lightning-config.json
      final path = event.path;
      if (path.contains('${Platform.pathSeparator}.') ||
          path.endsWith('.lightning-config.json')) {
        return;
      }

      // Debounce: wait for changes to settle before syncing
      _debounceTimer?.cancel();
      _debounceTimer = Timer(debounce, onChanged);
    });
  }

  void stop() {
    _subscription?.cancel();
    _subscription = null;
    _debounceTimer?.cancel();
    _debounceTimer = null;
    _watcher = null;
  }

  bool get isWatching => _subscription != null;
}
