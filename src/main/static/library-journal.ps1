param([string]$Root, [string]$Journal = "", [long]$Cursor = 0)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class LibraryJournal {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(SafeFileHandle volume, uint control, byte[] input, int inputSize, [Out] byte[] output, int outputSize, out int used, IntPtr overlapped);

    [StructLayout(LayoutKind.Sequential, Size = 24)]
    struct FileId {
        public uint Size;
        public uint Type;
        public ulong Id;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeFileHandle OpenFileById(SafeFileHandle volume, ref FileId id, uint access, uint share, IntPtr security, uint flags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder result, int size, uint flags);

    const uint QueryJournal = 0x000900f4;
    const uint ReadJournal = 0x000900bb;
    const int DirectoryAttribute = 0x10;
    const int LinkAttribute = 0x400;
    const uint DeleteOrRenameAway = 0x1200;
    const uint HardLinkChange = 0x10000;
    static readonly string[] Images = { ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif" };

    public sealed class Snapshot {
        public string Journal { get; set; }
        public string Cursor { get; set; }
        public string[] Paths { get; set; }
    }

    static string ResolveParent(SafeFileHandle volume, ulong id) {
        var descriptor = new FileId { Size = 24, Id = id };
        using (var parent = OpenFileById(volume, ref descriptor, 0, 7, IntPtr.Zero, 0x02000000)) {
            if (parent.IsInvalid) return null;
            var buffer = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandle(parent, buffer, buffer.Capacity, 0);
            if (length == 0 || length >= buffer.Capacity) return null;
            string name = buffer.ToString();
            return name.StartsWith(@"\\?\") ? name.Substring(4) : name;
        }
    }

    public static Snapshot Read(string root, string journal, long cursor) {
        root = Path.GetFullPath(root).TrimEnd('\\');
        string drive = Path.GetPathRoot(root + "\\");
        if (drive.Length != 3 || drive[1] != ':') return null;
        using (var volume = CreateFile(@"\\.\" + drive.Substring(0, 2), 0x80000000, 7, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
            if (volume.IsInvalid) return null;
            var header = new byte[80];
            int used;
            if (!DeviceIoControl(volume, QueryJournal, null, 0, header, header.Length, out used, IntPtr.Zero) || used < 56) return null;
            ulong journalId = BitConverter.ToUInt64(header, 0);
            long next = BitConverter.ToInt64(header, 16);
            long first = Math.Max(BitConverter.ToInt64(header, 8), BitConverter.ToInt64(header, 24));
            var result = new Snapshot { Journal = journalId.ToString(), Cursor = next.ToString() };
            if (journal != result.Journal || cursor < first || cursor > next) return result;
            if (next - cursor > 8 * 1024 * 1024) return result;

            var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var parents = new Dictionary<ulong, string>();
            var buffer = new byte[65536];
            while (cursor < next) {
                var request = new byte[40];
                BitConverter.GetBytes(cursor).CopyTo(request, 0);
                BitConverter.GetBytes(0x7fffffffU).CopyTo(request, 8);
                BitConverter.GetBytes(journalId).CopyTo(request, 32);
                if (!DeviceIoControl(volume, ReadJournal, request, request.Length, buffer, buffer.Length, out used, IntPtr.Zero) || used < 8) return result;
                long readUntil = BitConverter.ToInt64(buffer, 0);
                if (readUntil <= cursor) return result;
                cursor = readUntil;
                for (int offset = 8; offset < used;) {
                    if (used - offset < 60) return result;
                    int length = BitConverter.ToInt32(buffer, offset);
                    if (length < 60 || length > used - offset || BitConverter.ToUInt16(buffer, offset + 4) != 2) return result;
                    int end = offset + length;
                    if (BitConverter.ToInt64(buffer, offset + 24) >= next) break;
                    int attributes = BitConverter.ToInt32(buffer, offset + 52);
                    int nameLength = BitConverter.ToUInt16(buffer, offset + 56);
                    int nameOffset = BitConverter.ToUInt16(buffer, offset + 58);
                    if (nameOffset < 60 || nameOffset + nameLength > length) return result;
                    string name = Encoding.Unicode.GetString(buffer, offset + nameOffset, nameLength);
                    ulong parentId = BitConverter.ToUInt64(buffer, offset + 16);
                    uint reason = BitConverter.ToUInt32(buffer, offset + 40);
                    offset = end;

                    string extension = Path.GetExtension(name).ToLowerInvariant();
                    bool archive = extension == ".zip" || extension == ".cbz";
                    bool image = Array.IndexOf(Images, extension) >= 0;
                    bool info = name.Equals("info.txt", StringComparison.OrdinalIgnoreCase);
                    bool directory = (attributes & DirectoryAttribute) != 0;
                    // The journal name may refer to another hard link outside this library.
                    if ((reason & HardLinkChange) != 0) return result;
                    if (!archive && !image && !info && !directory) continue;
                    string parent;
                    if (!parents.TryGetValue(parentId, out parent)) {
                        parent = ResolveParent(volume, parentId);
                        if (parent == null) return result;
                        parents[parentId] = parent;
                    }
                    string changed = Path.Combine(parent, name);
                    if (root.Equals(changed, StringComparison.OrdinalIgnoreCase) ||
                        (directory && root.StartsWith(changed + "\\", StringComparison.OrdinalIgnoreCase))) return result;
                    if (!changed.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) continue;
                    if (directory || info || (attributes & LinkAttribute) != 0 ||
                        (archive && (reason & DeleteOrRenameAway) != 0)) return result;
                    string candidate = archive ? changed : parent;
                    if (!candidate.Equals(root, StringComparison.OrdinalIgnoreCase) &&
                        !Array.Exists(candidate.Substring(root.Length + 1).Split('\\'), part => part.StartsWith("."))) paths.Add(candidate);
                    if (paths.Count > 500) return result;
                }
            }
            result.Paths = new List<string>(paths).ToArray();
            return result;
        }
    }
}
'@

$snapshot = [LibraryJournal]::Read($Root, $Journal, $Cursor)
ConvertTo-Json -InputObject $snapshot -Compress
