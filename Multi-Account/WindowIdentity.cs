// 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
// "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public class WindowIdentity {
	[DllImport("user32.dll", EntryPoint = "OpenDesktopW", CharSet = CharSet.Unicode, SetLastError = true)]
	private static extern IntPtr OpenDesktop(string lpszDesktop, uint dwFlags, bool fInherit, uint dwDesiredAccess);
	[DllImport("user32.dll", SetLastError = true)]
	private static extern bool CloseDesktop(IntPtr hDesktop);
	[DllImport("user32.dll")]
	private static extern bool EnumDesktopWindows(IntPtr hDesktop, EnumWindowsProc lpEnumFunc, IntPtr lParam);
	[DllImport("user32.dll")]
	private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)]
	private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
	[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
	private static extern bool SetWindowText(IntPtr hWnd, string lpString);
	[DllImport("user32.dll")]
	private static extern bool IsWindowVisible(IntPtr hWnd);
	[DllImport("user32.dll")]
	private static extern bool IsIconic(IntPtr hWnd);
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	[DllImport("user32.dll")]
	private static extern bool IsWindow(IntPtr hWnd);
	[DllImport("user32.dll")]
	private static extern IntPtr GetWindow(IntPtr hWnd, uint command);
	[DllImport("user32.dll", SetLastError = true)]
	private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
	[DllImport("user32.dll", SetLastError = true)]
	private static extern IntPtr SendMessageTimeout(
		IntPtr hWnd,
		uint Msg,
		UIntPtr wParam,
		IntPtr lParam,
		uint fuFlags,
		uint uTimeout,
		out UIntPtr lpdwResult
	);
	[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
	private static extern IntPtr LoadImage(
		IntPtr hInst,
		string lpszName,
		uint uType,
		int cxDesired,
		int cyDesired,
		uint fuLoad
	);
	[DllImport("user32.dll", SetLastError = true)]
	private static extern bool DestroyIcon(IntPtr icon);
	[DllImport("user32.dll", SetLastError = true)]
	private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
	[DllImport("user32.dll")]
	private static extern bool SetForegroundWindow(IntPtr hWnd);
	[DllImport("user32.dll")]
	private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
	[DllImport("shell32.dll", SetLastError = true)]
	private static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, out IPropertyStore ppv);
	[DllImport("ole32.dll")]
	private static extern int PropVariantClear(ref PROPVARIANT pvar);
	private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
	[StructLayout(LayoutKind.Sequential)]
	private struct RECT {
		public int Left, Top, Right, Bottom;
		public int Width { get { return Right - Left; } }
		public int Height { get { return Bottom - Top; } }
	}
	[StructLayout(LayoutKind.Sequential, Pack = 4)]
	private struct PROPERTYKEY {
		public Guid fmtid;
		public uint pid;
		public PROPERTYKEY(Guid guid, uint id) {
			fmtid = guid;
			pid = id;
		}
	}
	[StructLayout(LayoutKind.Explicit, Size = 24)]
	private struct PROPVARIANT {
		[FieldOffset(0)] public ushort vt;
		[FieldOffset(2)] public ushort wReserved1;
		[FieldOffset(4)] public ushort wReserved2;
		[FieldOffset(6)] public ushort wReserved3;
		[FieldOffset(8)] public IntPtr pwszVal;
	}
	[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
	private interface IPropertyStore {
		[PreserveSig] int GetCount(out uint cProps);
		[PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
		[PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
		[PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
		[PreserveSig] int Commit();
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	[ComImport, Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
	private interface ITaskbarList3 {
		[PreserveSig] int HrInit();
		[PreserveSig] int AddTab(IntPtr hwnd);
		[PreserveSig] int DeleteTab(IntPtr hwnd);
		[PreserveSig] int ActivateTab(IntPtr hwnd);
		[PreserveSig] int SetActiveAlt(IntPtr hwnd);
		[PreserveSig] int MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fFullscreen);
		[PreserveSig] int SetProgressValue(IntPtr hwnd, ulong ullCompleted, ulong ullTotal);
		[PreserveSig] int SetProgressState(IntPtr hwnd, int tbpFlags);
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	[ComImport, Guid("56fdf344-fd6d-11d0-958a-006097c9a090"), ClassInterface(ClassInterfaceType.None)]
	private class TaskbarList {
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private interface IProfileWindowStrategy : IDisposable {
		void Apply(IntPtr hwnd, bool periodicCheck);
		void Initialize();
		int ResolveFallbackProcessId(IntPtr desktop);
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private sealed class BrandedWindowStrategy : IProfileWindowStrategy {
		private readonly string appId;
		private readonly string displayName;
		private readonly string iconPath;
		private readonly string prefix;
		private readonly string relaunch;
		private readonly HashSet<IntPtr> styled = new HashSet<IntPtr>();
		private IntPtr big = IntPtr.Zero;
		private IntPtr small = IntPtr.Zero;
		public BrandedWindowStrategy(string profileId, string iconPath, string relaunch) {
			appId = "Anomaly.OpenCode." + profileId;
			displayName = "OpenCode " + profileId;
			this.iconPath = iconPath;
			prefix = "[" + profileId + "] ";
			this.relaunch = relaunch;
		}
		public void Apply(IntPtr hwnd, bool periodicCheck) {
			bool hasIcons = IntPtr.Zero != big && IntPtr.Zero != small;
			if (!hasIcons) {
				if (!styled.Contains(hwnd)) {
					EnsureWindowAppId(hwnd, appId);
					styled.Add(hwnd);
				}
			}
			else if (!styled.Contains(hwnd) || periodicCheck) {
				UIntPtr current;
				IntPtr res = SendMessageTimeout(hwnd, WM_GETICON, (UIntPtr)ICON_SMALL, IntPtr.Zero, SMTO_ABORTIFHUNG, 500, out current);
				if (!styled.Contains(hwnd) || (IntPtr.Zero != res && (current.ToUInt64() & 0xFFFFFFFFL) != ((ulong)small.ToInt64() & 0xFFFFFFFFL))) {
					ApplyWindowProperties(hwnd, big, small, appId, iconPath, relaunch, displayName, prefix);
					styled.Add(hwnd);
				}
				else {
					EnsureTitlePrefix(hwnd, prefix);
				}
			}
		}
		public void Dispose() {
			if (IntPtr.Zero != small) {
				DestroyIcon(small);
				small = IntPtr.Zero;
			}
			if (IntPtr.Zero != big) {
				DestroyIcon(big);
				big = IntPtr.Zero;
			}
		}
		public void Initialize() {
			big = LoadImage(IntPtr.Zero, iconPath, IMAGE_ICON, 32, 32, LR_LOADFROMFILE);
			small = LoadImage(IntPtr.Zero, iconPath, IMAGE_ICON, 16, 16, LR_LOADFROMFILE);
			if (IntPtr.Zero == big || IntPtr.Zero == small) {
				Dispose();
			}
		}
		public int ResolveFallbackProcessId(IntPtr desktop) {
			return FindProcessByAppUserModelId(desktop, appId);
		}
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private sealed class ProgressOnlyWindowStrategy : IProfileWindowStrategy {
		private readonly string appId;
		private readonly bool isPrimary;
		private readonly HashSet<IntPtr> tagged = new HashSet<IntPtr>();
		public ProgressOnlyWindowStrategy(string profileId) {
			appId = "Anomaly.OpenCode." + profileId;
			isPrimary = string.Equals("A0", profileId, StringComparison.OrdinalIgnoreCase);
		}
		public void Apply(IntPtr hwnd, bool periodicCheck) {
			if (!isPrimary && !tagged.Contains(hwnd)) {
				EnsureWindowAppId(hwnd, appId);
				tagged.Add(hwnd);
			}
		}
		public void Dispose() {
		}
		public void Initialize() {
		}
		public int ResolveFallbackProcessId(IntPtr desktop) {
			return isPrimary ? FindPrimaryOpenCodeProcess(desktop) : FindProcessByAppUserModelId(desktop, appId);
		}
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private sealed class TaskbarProgressSuppressor : IDisposable {
		private const int TBPF_NOPROGRESS = 0;
		private ITaskbarList3 taskbar;
		public bool Clear(IntPtr hwnd) {
			bool r = false;
			if (IntPtr.Zero != hwnd && EnsureInitialized()) {
				try {
					if (0 == taskbar.SetProgressState(hwnd, TBPF_NOPROGRESS)) {
						r = true;
					}
					else {
						Reset();
					}
				}
				catch (COMException) {
					Reset();
				}
				catch (InvalidCastException) {
					Reset();
				}
			}
			return r;
		}
		public void Dispose() {
			Reset();
		}
		private bool EnsureInitialized() {
			bool r = null != taskbar;
			if (!r) {
				try {
					var instance = (ITaskbarList3)new TaskbarList();
					if (0 == instance.HrInit()) {
						taskbar = instance;
						r = true;
					}
					else {
						Marshal.ReleaseComObject(instance);
					}
				}
				catch (COMException) {
					Reset();
				}
				catch (InvalidCastException) {
					Reset();
				}
			}
			return r;
		}
		private void Reset() {
			if (null != taskbar) {
				try {
					Marshal.ReleaseComObject(taskbar);
				}
				catch (COMException) {
				}
				taskbar = null;
			}
		}
	}
	private const uint WM_GETICON = 0x007F;
	private const uint WM_SETICON = 0x0080;
	private const uint ICON_SMALL = 0;
	private const uint ICON_BIG = 1;
	private const uint IMAGE_ICON = 1;
	private const uint LR_LOADFROMFILE = 0x0010;
	private const uint SMTO_ABORTIFHUNG = 0x0002;
	private const uint SWP_NOMOVE = 0x0002;
	private const uint SWP_NOSIZE = 0x0001;
	private const uint SWP_NOZORDER = 0x0004;
	private const uint SWP_NOACTIVATE = 0x0010;
	private const uint SWP_FRAMECHANGED = 0x0020;
	private const int SW_RESTORE = 9;
	private const uint DESKTOP_ACCESS = 0x00C1;
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private const int BrandingCheckStride = 7;
	private const int WatchPollIntervalMs = 150;
	private static readonly PROPERTYKEY AppIdKey = new PROPERTYKEY(new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), 5);
	private static readonly PROPERTYKEY RelaunchCommandKey = new PROPERTYKEY(new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), 2);
	private static readonly PROPERTYKEY RelaunchIconKey = new PROPERTYKEY(new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), 3);
	private static readonly PROPERTYKEY RelaunchNameKey = new PROPERTYKEY(new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), 4);
	// 2026-12-12 "Activate an open profile window instead of spawning a second OpenCode process": https://github.com/dmitry-ai/opencode-addons/issues/7
	private static int Activate(string profileId) {
		int r = 3;
		IntPtr desktop = OpenDesktop("Default", 0, false, DESKTOP_ACCESS);
		if (IntPtr.Zero != desktop) {
			try {
				IntPtr window = FindWindowByAppUserModelId(desktop, "Anomaly.OpenCode." + profileId);
				if (IntPtr.Zero != window) {
					if (IsIconic(window)) {
						ShowWindow(window, SW_RESTORE);
					}
					SetForegroundWindow(window);
					r = 0;
				}
			}
			finally {
				CloseDesktop(desktop);
			}
		}
		return r;
	}
	private static void ApplyWindowProperties(IntPtr window, IntPtr big, IntPtr small, string appId, string iconPath, string relaunch, string displayName, string prefix) {
		IPropertyStore store = null;
		try {
			Guid guid = typeof(IPropertyStore).GUID;
			Marshal.ThrowExceptionForHR(SHGetPropertyStoreForWindow(window, ref guid, out store));
			SetStringProperty(store, AppIdKey, appId);
			SetStringProperty(store, RelaunchIconKey, iconPath + ",0");
			SetStringProperty(store, RelaunchNameKey, displayName);
			if (!string.IsNullOrEmpty(relaunch)) {
				SetStringProperty(store, RelaunchCommandKey, relaunch);
			}
			Marshal.ThrowExceptionForHR(store.Commit());
			UIntPtr ignored;
			SendMessageTimeout(window, WM_SETICON, (UIntPtr)ICON_BIG, big, SMTO_ABORTIFHUNG, 1000, out ignored);
			SendMessageTimeout(window, WM_SETICON, (UIntPtr)ICON_SMALL, small, SMTO_ABORTIFHUNG, 1000, out ignored);
			EnsureTitlePrefix(window, prefix);
			SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
		}
		catch (COMException) {
		}
		finally {
			if (null != store) {
				Marshal.ReleaseComObject(store);
			}
		}
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private static int ClearProgress(string rawHandle) {
		int r = 2;
		long handleVal;
		if (long.TryParse(rawHandle, out handleVal) && 0 < handleVal) {
			IntPtr hwnd = new IntPtr(handleVal);
			if (IsWindow(hwnd)) {
				using (var suppressor = new TaskbarProgressSuppressor()) {
					if (suppressor.Clear(hwnd)) {
						r = 0;
					}
				}
			}
		}
		return r;
	}
	private static void EnsureTitlePrefix(IntPtr window, string prefix) {
		var title = new StringBuilder(512);
		GetWindowText(window, title, title.Capacity);
		string current = title.ToString();
		if (0 < current.Length && !current.StartsWith(prefix, StringComparison.Ordinal)) {
			SetWindowText(window, prefix + current);
		}
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private static void EnsureWindowAppId(IntPtr window, string appId) {
		IPropertyStore store = null;
		try {
			Guid guid = typeof(IPropertyStore).GUID;
			Marshal.ThrowExceptionForHR(SHGetPropertyStoreForWindow(window, ref guid, out store));
			SetStringProperty(store, AppIdKey, appId);
			Marshal.ThrowExceptionForHR(store.Commit());
		}
		catch (COMException) {
		}
		finally {
			if (null != store) {
				Marshal.ReleaseComObject(store);
			}
		}
	}
	// 2026-12-12 "Activate an open profile window instead of spawning a second OpenCode process": https://github.com/dmitry-ai/opencode-addons/issues/7
	private static IntPtr FindWindowByAppUserModelId(IntPtr desktop, string appId) {
		IntPtr found = IntPtr.Zero;
		EnumWindowsProc callback = (window, data) => {
			if (IsTopLevelAppWindow(window) && string.Equals(appId, ReadWindowAppId(window), StringComparison.OrdinalIgnoreCase)) {
				found = window;
				return false;
			}
			return true;
		};
		EnumDesktopWindows(desktop, callback, IntPtr.Zero);
		return found;
	}
	private static int FindProcessByAppUserModelId(IntPtr desktop, string appId) {
		int foundPid = 0;
		EnumWindowsProc callback = (window, data) => {
			if (IsTopLevelAppWindow(window) && string.Equals(appId, ReadWindowAppId(window), StringComparison.OrdinalIgnoreCase)) {
				uint windowPid;
				GetWindowThreadProcessId(window, out windowPid);
				if (0 < windowPid) {
					foundPid = (int)windowPid;
					return false;
				}
			}
			return true;
		};
		EnumDesktopWindows(desktop, callback, IntPtr.Zero);
		return foundPid;
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private static int FindPrimaryOpenCodeProcess(IntPtr desktop) {
		int foundPid = 0;
		EnumWindowsProc callback = (window, data) => {
			bool cont = true;
			if (IsTopLevelAppWindow(window)) {
				string windowAppId = ReadWindowAppId(window);
				if (string.IsNullOrEmpty(windowAppId) || !windowAppId.StartsWith("Anomaly.OpenCode.", StringComparison.OrdinalIgnoreCase)) {
					uint windowPid;
					GetWindowThreadProcessId(window, out windowPid);
					if (0 < windowPid && IsOpenCodeProcess((int)windowPid)) {
						foundPid = (int)windowPid;
						cont = false;
					}
				}
			}
			return cont;
		};
		EnumDesktopWindows(desktop, callback, IntPtr.Zero);
		return foundPid;
	}
	private static List<IntPtr> FindVisibleWindowsForProcess(int pid, IntPtr desktop) {
		var r = new List<IntPtr>();
		EnumWindowsProc callback = (window, data) => {
			uint windowPid;
			GetWindowThreadProcessId(window, out windowPid);
			if (windowPid == (uint)pid && IsTopLevelAppWindow(window)) {
				r.Add(window);
			}
			return true;
		};
		if (!EnumDesktopWindows(desktop, callback, IntPtr.Zero)) {
			throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot enumerate OpenCode windows.");
		}
		return r;
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private static bool IsOpenCodeProcess(int pid) {
		bool r = false;
		try {
			using (Process proc = Process.GetProcessById(pid)) {
				string name = proc.ProcessName;
				r = string.Equals("opencode-desktop", name, StringComparison.OrdinalIgnoreCase)
					|| string.Equals("OpenCode", name, StringComparison.OrdinalIgnoreCase);
			}
		}
		catch (ArgumentException) {
		}
		catch (InvalidOperationException) {
		}
		catch (Win32Exception) {
		}
		return r;
	}
	private static bool IsTopLevelAppWindow(IntPtr window) {
		if (!IsWindowVisible(window)) {
			return false;
		}
		IntPtr owner = GetWindow(window, 4);
		if (IntPtr.Zero != owner && IsWindowVisible(owner)) {
			return false;
		}
		RECT rect;
		return GetWindowRect(window, out rect)
			&& (
				IsIconic(window)
				|| (-10000 >= rect.Left && -10000 >= rect.Top)
				|| (200 < rect.Width && 200 < rect.Height)
			);
	}
	[STAThread]
	public static int Main(string[] args) {
		if (2 == args.Length && "--activate" == args[0]) {
			return Activate(args[1]);
		}
		// 2026-12-27
		// "Suppress Windows taskbar progress animation across all OpenCode profiles":
		// https://github.com/dmitry-ai/opencode-addons/issues/26
		if (2 == args.Length && "--clear-progress" == args[0]) {
			return ClearProgress(args[1]);
		}
		int r = 0;
		int pid = 0;
		string profileId = null;
		string iconPath = null;
		string relaunch = null;
		bool suppressProgressOnly = false;
		for (int i = 0; i < args.Length; i += 1) {
			if ("--suppress-progress-only" == args[i]) {
				suppressProgressOnly = true;
			}
			else if (i + 1 < args.Length) {
				if ("--pid" == args[i]) {
					int.TryParse(args[i + 1], out pid);
					i += 1;
				}
				else if ("--id" == args[i]) {
					profileId = args[i + 1];
					i += 1;
				}
				else if ("--icon" == args[i]) {
					iconPath = args[i + 1];
					i += 1;
				}
				else if ("--relaunch" == args[i]) {
					relaunch = args[i + 1];
					i += 1;
				}
			}
		}
		if (0 >= pid || string.IsNullOrEmpty(profileId) || (!suppressProgressOnly && string.IsNullOrEmpty(iconPath))) {
			return 1;
		}
		string mutexName = @"Local\OpenCode_WindowIdentity_" + profileId;
		bool owned = false;
		using (var mutex = new Mutex(false, mutexName)) {
			try {
				try {
					owned = mutex.WaitOne(0);
				}
				catch (AbandonedMutexException) {
					owned = true;
				}
				if (owned) {
					IntPtr desktop = OpenDesktop("Default", 0, false, DESKTOP_ACCESS);
					if (IntPtr.Zero != desktop) {
						try {
							using (IProfileWindowStrategy strategy = suppressProgressOnly
								? (IProfileWindowStrategy)new ProgressOnlyWindowStrategy(profileId)
								: new BrandedWindowStrategy(profileId, iconPath, relaunch)) {
								// 2026-12-29
								// "Enforce atomic persistence in OpenCode Addons":
								// https://github.com/dmitry-ai/opencode-addons/issues/27
								Process target = ResolveTargetProcess(pid, desktop, strategy);
								try {
									if (null != target) {
										IntPtr firstWindow = WaitForFirstWindow(target, desktop);
										if (IntPtr.Zero == firstWindow && target.HasExited) {
											target.Dispose();
											target = ResolveExistingTargetProcess(desktop, strategy);
											if (null != target) {
												firstWindow = WaitForFirstWindow(target, desktop);
											}
										}
										if (null != target && IntPtr.Zero != firstWindow) {
											strategy.Initialize();
											using (var suppressor = new TaskbarProgressSuppressor()) {
												int tick = 0;
												while (!target.HasExited) {
													var windows = FindVisibleWindowsForProcess(target.Id, desktop);
													bool periodicCheck = 0 == (tick % BrandingCheckStride);
													foreach (IntPtr hwnd in windows) {
														suppressor.Clear(hwnd);
														strategy.Apply(hwnd, periodicCheck);
													}
													tick += 1;
													if (target.WaitForExit(WatchPollIntervalMs)) {
														break;
													}
												}
											}
										}
									}
								}
								finally {
									if (null != target) {
										target.Dispose();
									}
								}
							}
						}
						finally {
							CloseDesktop(desktop);
						}
					}
				}
			}
			finally {
				if (owned) {
					mutex.ReleaseMutex();
				}
			}
		}
		return r;
	}
	private static string ReadWindowAppId(IntPtr window) {
		IPropertyStore store = null;
		PROPVARIANT pv = new PROPVARIANT();
		try {
			Guid guid = typeof(IPropertyStore).GUID;
			if (0 != SHGetPropertyStoreForWindow(window, ref guid, out store) || null == store) {
				return null;
			}
			PROPERTYKEY key = AppIdKey;
			if (0 != store.GetValue(ref key, out pv)) {
				return null;
			}
			return 31 == pv.vt && IntPtr.Zero != pv.pwszVal ? Marshal.PtrToStringUni(pv.pwszVal) : null;
		}
		catch (COMException) {
			return null;
		}
		finally {
			PropVariantClear(ref pv);
			if (null != store) {
				Marshal.ReleaseComObject(store);
			}
		}
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private static Process ResolveExistingTargetProcess(IntPtr desktop, IProfileWindowStrategy strategy) {
		Process r = null;
		int existingPid = strategy.ResolveFallbackProcessId(desktop);
		if (0 < existingPid) {
			try {
				r = Process.GetProcessById(existingPid);
			}
			catch (ArgumentException) {
			}
		}
		return r;
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private static Process ResolveTargetProcess(int pid, IntPtr desktop, IProfileWindowStrategy strategy) {
		Process r = null;
		// 2026-12-29
		// "Enforce atomic persistence in OpenCode Addons":
		// https://github.com/dmitry-ai/opencode-addons/issues/27
		Process candidate = null;
		try {
			candidate = Process.GetProcessById(pid);
			if (!candidate.HasExited) {
				r = candidate;
				candidate = null;
			}
		}
		catch (ArgumentException) {
		}
		catch (InvalidOperationException) {
		}
		catch (Win32Exception) {
		}
		finally {
			if (null != candidate) {
				candidate.Dispose();
			}
		}
		if (null == r) {
			r = ResolveExistingTargetProcess(desktop, strategy);
		}
		return r;
	}
	private static void SetStringProperty(IPropertyStore store, PROPERTYKEY key, string value) {
		var variant = new PROPVARIANT { vt = 31, pwszVal = Marshal.StringToCoTaskMemUni(value) };
		try {
			Marshal.ThrowExceptionForHR(store.SetValue(ref key, ref variant));
		}
		finally {
			Marshal.FreeCoTaskMem(variant.pwszVal);
		}
	}
	// 2026-12-27
	// "Suppress Windows taskbar progress animation across all OpenCode profiles":
	// https://github.com/dmitry-ai/opencode-addons/issues/26
	private static IntPtr WaitForFirstWindow(Process target, IntPtr desktop) {
		IntPtr r = IntPtr.Zero;
		var timer = Stopwatch.StartNew();
		while (30000 > timer.ElapsedMilliseconds && !target.HasExited) {
			var windows = FindVisibleWindowsForProcess(target.Id, desktop);
			if (0 < windows.Count) {
				r = windows[0];
				break;
			}
			Thread.Sleep(WatchPollIntervalMs);
		}
		return r;
	}
}
