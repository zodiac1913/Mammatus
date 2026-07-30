import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

class AuthService {
  static const _tokenKey = 'lightning_token';
  static const _serverKey = 'lightning_server';
  static const _usernameKey = 'lightning_username';

  Future<String?> get token async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_tokenKey);
  }

  Future<String?> get serverUrl async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_serverKey);
  }

  Future<String?> get username async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_usernameKey);
  }

  Future<bool> isLoggedIn() async {
    final t = await token;
    final s = await serverUrl;
    return t != null && s != null;
  }

  Future<String> login(String server, String email, String password) async {
    // Strip trailing slash from server URL
    final cleanServer = server.endsWith('/') ? server.substring(0, server.length - 1) : server;
    final url = Uri.parse('$cleanServer/api/auth/login');
    
    final http.Response response;
    try {
      response = await http.post(
        url,
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({'email': email, 'password': password}),
      );
    } catch (e) {
      throw Exception('Could not connect to server: $e');
    }

    if (response.statusCode == 404) {
      throw Exception('Server not found. Check the URL.');
    }

    Map<String, dynamic> data;
    try {
      data = jsonDecode(response.body);
    } catch (_) {
      throw Exception('Server returned an invalid response (${response.statusCode})');
    }

    if (response.statusCode != 200) {
      throw Exception(data['error'] ?? 'Login failed');
    }

    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_tokenKey, data['token']);
    await prefs.setString(_serverKey, cleanServer);
    await prefs.setString(_usernameKey, data['user']['username']);

    return data['token'];
  }

  Future<void> logout() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_tokenKey);
    await prefs.remove(_serverKey);
    await prefs.remove(_usernameKey);
  }
}
