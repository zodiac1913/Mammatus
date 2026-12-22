const std = @import("std");
const fs = std.fs;
const mem = std.mem;
const Allocator = std.mem.Allocator;

// ============================================================
// Mammatus Storage Engine
// Exposes C ABI functions for Bun FFI consumption
// ============================================================

var gpa = std.heap.GeneralPurposeAllocator(.{}){};
const allocator = gpa.allocator();

var data_dir: ?[]const u8 = null;

/// Initialize the storage engine with a base data directory
export fn storage_init(path_ptr: [*]const u8, path_len: usize) callconv(.C) i32 {
    const path = path_ptr[0..path_len];

    // Create base directory if it doesn't exist
    fs.cwd().makePath(path) catch |err| {
        std.log.err("Failed to create data dir: {}", .{err});
        return -1;
    };

    data_dir = allocator.dupe(u8, path) catch return -1;
    return 0;
}

/// Create a directory relative to data root
/// user_id is used to namespace: /data/{user_id}/{relative_path}
export fn storage_mkdir(
    user_id_ptr: [*]const u8,
    user_id_len: usize,
    path_ptr: [*]const u8,
    path_len: usize,
) callconv(.C) i32 {
    const base = data_dir orelse return -1;
    const user_id = user_id_ptr[0..user_id_len];
    const rel_path = path_ptr[0..path_len];

    const full_path = std.fmt.allocPrint(allocator, "{s}/{s}/{s}", .{ base, user_id, rel_path }) catch return -1;
    defer allocator.free(full_path);

    fs.cwd().makePath(full_path) catch |err| {
        std.log.err("mkdir failed: {}", .{err});
        return -1;
    };

    return 0;
}

/// Write a file. Creates parent directories as needed.
export fn storage_write_file(
    user_id_ptr: [*]const u8,
    user_id_len: usize,
    path_ptr: [*]const u8,
    path_len: usize,
    content_ptr: [*]const u8,
    content_len: usize,
) callconv(.C) i32 {
    const base = data_dir orelse return -1;
    const user_id = user_id_ptr[0..user_id_len];
    const rel_path = path_ptr[0..path_len];
    const content = content_ptr[0..content_len];

    const full_path = std.fmt.allocPrint(allocator, "{s}/{s}/{s}", .{ base, user_id, rel_path }) catch return -1;
    defer allocator.free(full_path);

    // Ensure parent directory exists
    if (std.fs.path.dirname(full_path)) |dir| {
        fs.cwd().makePath(dir) catch |err| {
            std.log.err("Failed to create parent dir: {}", .{err});
            return -1;
        };
    }

    const file = fs.cwd().createFile(full_path, .{}) catch |err| {
        std.log.err("Failed to create file: {}", .{err});
        return -1;
    };
    defer file.close();

    file.writeAll(content) catch |err| {
        std.log.err("Failed to write file: {}", .{err});
        return -1;
    };

    return 0;
}

/// Read a file. Returns pointer and length via out params.
/// Caller must free with storage_free_buffer.
export fn storage_read_file(
    user_id_ptr: [*]const u8,
    user_id_len: usize,
    path_ptr: [*]const u8,
    path_len: usize,
    out_ptr: *[*]u8,
    out_len: *usize,
) callconv(.C) i32 {
    const base = data_dir orelse return -1;
    const user_id = user_id_ptr[0..user_id_len];
    const rel_path = path_ptr[0..path_len];

    const full_path = std.fmt.allocPrint(allocator, "{s}/{s}/{s}", .{ base, user_id, rel_path }) catch return -1;
    defer allocator.free(full_path);

    const file = fs.cwd().openFile(full_path, .{}) catch return -1;
    defer file.close();

    const stat = file.stat() catch return -1;
    const size = stat.size;

    const buffer = allocator.alloc(u8, size) catch return -1;
    const bytes_read = file.readAll(buffer) catch {
        allocator.free(buffer);
        return -1;
    };

    out_ptr.* = buffer.ptr;
    out_len.* = bytes_read;
    return 0;
}

/// Free a buffer allocated by storage_read_file
export fn storage_free_buffer(ptr: [*]u8, len: usize) callconv(.C) void {
    allocator.free(ptr[0..len]);
}

/// Delete a file
export fn storage_delete_file(
    user_id_ptr: [*]const u8,
    user_id_len: usize,
    path_ptr: [*]const u8,
    path_len: usize,
) callconv(.C) i32 {
    const base = data_dir orelse return -1;
    const user_id = user_id_ptr[0..user_id_len];
    const rel_path = path_ptr[0..path_len];

    const full_path = std.fmt.allocPrint(allocator, "{s}/{s}/{s}", .{ base, user_id, rel_path }) catch return -1;
    defer allocator.free(full_path);

    fs.cwd().deleteFile(full_path) catch |err| {
        std.log.err("Failed to delete file: {}", .{err});
        return -1;
    };

    return 0;
}

/// Delete a directory (must be empty)
export fn storage_delete_dir(
    user_id_ptr: [*]const u8,
    user_id_len: usize,
    path_ptr: [*]const u8,
    path_len: usize,
) callconv(.C) i32 {
    const base = data_dir orelse return -1;
    const user_id = user_id_ptr[0..user_id_len];
    const rel_path = path_ptr[0..path_len];

    const full_path = std.fmt.allocPrint(allocator, "{s}/{s}/{s}", .{ base, user_id, rel_path }) catch return -1;
    defer allocator.free(full_path);

    fs.cwd().deleteDir(full_path) catch |err| {
        std.log.err("Failed to delete dir: {}", .{err});
        return -1;
    };

    return 0;
}

/// Get file size (returns -1 on error)
export fn storage_file_size(
    user_id_ptr: [*]const u8,
    user_id_len: usize,
    path_ptr: [*]const u8,
    path_len: usize,
) callconv(.C) i64 {
    const base = data_dir orelse return -1;
    const user_id = user_id_ptr[0..user_id_len];
    const rel_path = path_ptr[0..path_len];

    const full_path = std.fmt.allocPrint(allocator, "{s}/{s}/{s}", .{ base, user_id, rel_path }) catch return -1;
    defer allocator.free(full_path);

    const file = fs.cwd().openFile(full_path, .{}) catch return -1;
    defer file.close();

    const stat = file.stat() catch return -1;
    return @intCast(stat.size);
}

/// Check if a path exists (1 = exists, 0 = not found, -1 = error)
export fn storage_exists(
    user_id_ptr: [*]const u8,
    user_id_len: usize,
    path_ptr: [*]const u8,
    path_len: usize,
) callconv(.C) i32 {
    const base = data_dir orelse return -1;
    const user_id = user_id_ptr[0..user_id_len];
    const rel_path = path_ptr[0..path_len];

    const full_path = std.fmt.allocPrint(allocator, "{s}/{s}/{s}", .{ base, user_id, rel_path }) catch return -1;
    defer allocator.free(full_path);

    fs.cwd().access(full_path, .{}) catch return 0;
    return 1;
}

test "basic storage operations" {
    const test_allocator = std.testing.allocator;
    _ = test_allocator;

    // Init with temp dir
    const tmp = "/tmp/mammatus_test";
    const result = storage_init(tmp.ptr, tmp.len);
    try std.testing.expectEqual(@as(i32, 0), result);
}
