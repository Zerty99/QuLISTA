using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("__DISPLAY_NAME__ Setup")]
[assembly: AssemblyProduct("__DISPLAY_NAME__")]
[assembly: AssemblyCompany("Zerty99")]
[assembly: AssemblyCopyright("Copyright (c) 2026 Zerty99")]
[assembly: AssemblyVersion("__ASSEMBLY_VERSION__")]
[assembly: AssemblyFileVersion("__ASSEMBLY_VERSION__")]

namespace QuListaProtectedInstaller
{
    internal static class Program
    {
        private const string ProductId = "__PRODUCT_ID__";
        private const string DisplayName = "__DISPLAY_NAME__";
        private const string ApplicationExeName = "__APP_EXE__";
        private const string BuildVersion = "__BUILD_VERSION__";
        private const string PayloadResourceName = "QuLista.Payload.zip";

        [STAThread]
        private static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool testMode = String.Equals(
                Environment.GetEnvironmentVariable("QULISTA_INSTALL_TEST_MODE"),
                "1",
                StringComparison.Ordinal
            );
            bool quiet = testMode || HasArgument(args, "/quiet");
            bool noLaunch = testMode || HasArgument(args, "/no-launch");
            string stagingDirectory = null;
            Mutex installerMutex = new Mutex(false, @"Local\QuLISTA-Installer-" + ProductId);
            bool ownsInstallerMutex = false;

            try
            {
                ownsInstallerMutex = installerMutex.WaitOne(0, false);
            }
            catch (AbandonedMutexException)
            {
                ownsInstallerMutex = true;
            }
            if (!ownsInstallerMutex)
            {
                if (!quiet)
                {
                    MessageBox.Show(
                        "Встановлення " + DisplayName + " вже запущено.",
                        DisplayName,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                }
                installerMutex.Dispose();
                return 3;
            }

            try
            {
                string targetDirectory = GetTargetDirectory(testMode);
                EnsureSafeTarget(targetDirectory, testMode);

                if (!quiet)
                {
                    DialogResult answer = MessageBox.Show(
                        "Встановити " + DisplayName + " на цей комп'ютер?\n\n" +
                        "Програма буде встановлена для поточного користувача. " +
                        "Робочі дані зберігатимуться окремо й не видалятимуться під час оновлення.",
                        DisplayName + " — встановлення",
                        MessageBoxButtons.YesNo,
                        MessageBoxIcon.Question
                    );
                    if (answer != DialogResult.Yes) return 2;
                }

                EnsureApplicationIsStopped(targetDirectory);
                stagingDirectory = Path.Combine(
                    Path.GetTempPath(),
                    "QuLISTA-install-" + ProductId + "-" + Guid.NewGuid().ToString("N")
                );
                Directory.CreateDirectory(stagingDirectory);
                ExtractPayload(stagingDirectory);
                InstallPayload(stagingDirectory, targetDirectory);
                Directory.CreateDirectory(Path.Combine(targetDirectory, "data", "logs"));
                WriteInstallInformation(targetDirectory);

                if (!testMode)
                {
                    CreateShortcuts(targetDirectory);
                }

                string applicationPath = Path.Combine(targetDirectory, ApplicationExeName);
                if (!File.Exists(applicationPath))
                {
                    throw new InvalidOperationException("Встановлений EXE-файл не знайдено.");
                }

                if (!noLaunch)
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = applicationPath,
                        WorkingDirectory = targetDirectory,
                        UseShellExecute = true
                    });
                }

                if (!quiet)
                {
                    MessageBox.Show(
                        DisplayName + " успішно встановлено.\n\n" +
                        "Ярлик створено на робочому столі та в меню «Пуск».",
                        DisplayName,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                }
                return 0;
            }
            catch (Exception error)
            {
                if (!quiet)
                {
                    MessageBox.Show(
                        "Не вдалося встановити " + DisplayName + ".\n\n" + error.Message,
                        DisplayName + " — помилка",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                return 1;
            }
            finally
            {
                if (!String.IsNullOrWhiteSpace(stagingDirectory))
                {
                    TryDeleteDirectory(stagingDirectory);
                }
                installerMutex.ReleaseMutex();
                installerMutex.Dispose();
            }
        }

        private static bool HasArgument(IEnumerable<string> args, string expected)
        {
            foreach (string arg in args)
            {
                if (String.Equals(arg, expected, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        private static string GetTargetDirectory(bool testMode)
        {
            if (testMode)
            {
                string testRoot = Environment.GetEnvironmentVariable("QULISTA_INSTALL_TEST_ROOT");
                if (String.IsNullOrWhiteSpace(testRoot))
                {
                    throw new InvalidOperationException("QULISTA_INSTALL_TEST_ROOT is required in installer test mode.");
                }
                return Path.GetFullPath(Path.Combine(testRoot, ProductId));
            }

            string localApplicationData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.GetFullPath(Path.Combine(localApplicationData, "QuLISTA", ProductId));
        }

        private static void EnsureSafeTarget(string targetDirectory, bool testMode)
        {
            string allowedRoot = testMode
                ? Path.GetFullPath(Environment.GetEnvironmentVariable("QULISTA_INSTALL_TEST_ROOT"))
                : Path.GetFullPath(Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "QuLISTA"
                ));

            string allowedPrefix = allowedRoot.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string target = Path.GetFullPath(targetDirectory);
            if (!target.StartsWith(allowedPrefix, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("Небезпечний шлях встановлення відхилено.");
            }
        }

        private static void EnsureApplicationIsStopped(string targetDirectory)
        {
            string expectedPath = Path.GetFullPath(Path.Combine(targetDirectory, ApplicationExeName));
            string processName = Path.GetFileNameWithoutExtension(ApplicationExeName);
            foreach (Process process in Process.GetProcessesByName(processName))
            {
                try
                {
                    string runningPath = Path.GetFullPath(process.MainModule.FileName);
                    if (String.Equals(runningPath, expectedPath, StringComparison.OrdinalIgnoreCase))
                    {
                        throw new InvalidOperationException(
                            DisplayName + " зараз запущено. Закрийте його або використайте ярлик «Зупинити», потім повторіть встановлення."
                        );
                    }
                }
                catch (System.ComponentModel.Win32Exception)
                {
                    // A protected process with the same name is not installation evidence.
                }
                finally
                {
                    process.Dispose();
                }
            }
        }

        private static void ExtractPayload(string destinationDirectory)
        {
            Assembly assembly = Assembly.GetExecutingAssembly();
            using (Stream payload = assembly.GetManifestResourceStream(PayloadResourceName))
            {
                if (payload == null)
                {
                    throw new InvalidOperationException("Вбудований пакет програми не знайдено.");
                }

                using (ZipArchive archive = new ZipArchive(payload, ZipArchiveMode.Read, false))
                {
                    string safeRoot = Path.GetFullPath(destinationDirectory)
                        .TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string relativePath = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                        string destinationPath = Path.GetFullPath(Path.Combine(destinationDirectory, relativePath));
                        if (!destinationPath.StartsWith(safeRoot, StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidDataException("Небезпечний шлях у пакеті встановлення.");
                        }

                        if (String.IsNullOrEmpty(entry.Name))
                        {
                            Directory.CreateDirectory(destinationPath);
                            continue;
                        }

                        string parent = Path.GetDirectoryName(destinationPath);
                        if (!String.IsNullOrWhiteSpace(parent)) Directory.CreateDirectory(parent);
                        using (Stream input = entry.Open())
                        using (FileStream output = new FileStream(destinationPath, FileMode.Create, FileAccess.Write, FileShare.None))
                        {
                            input.CopyTo(output);
                        }
                    }
                }
            }
        }

        private static void InstallPayload(string stagingDirectory, string targetDirectory)
        {
            ValidatePayloadRoot(stagingDirectory);

            string parentDirectory = Path.GetDirectoryName(targetDirectory);
            if (String.IsNullOrWhiteSpace(parentDirectory))
            {
                throw new InvalidOperationException("Не вдалося визначити папку встановлення.");
            }
            Directory.CreateDirectory(parentDirectory);

            string transactionId = Guid.NewGuid().ToString("N");
            string preparedDirectory = Path.Combine(
                parentDirectory,
                "." + ProductId + ".install-" + transactionId
            );
            string backupDirectory = Path.Combine(
                parentDirectory,
                "." + ProductId + ".backup-" + transactionId
            );
            bool previousInstallMoved = false;
            bool preparedInstallActivated = false;
            bool dataMoved = false;
            bool committed = false;

            try
            {
                CopyDirectory(stagingDirectory, preparedDirectory);

                if (Directory.Exists(targetDirectory))
                {
                    Directory.Move(targetDirectory, backupDirectory);
                    previousInstallMoved = true;
                }

                Directory.Move(preparedDirectory, targetDirectory);
                preparedInstallActivated = true;

                if (previousInstallMoved)
                {
                    string previousData = Path.Combine(backupDirectory, "data");
                    if (Directory.Exists(previousData))
                    {
                        string activeData = Path.Combine(targetDirectory, "data");
                        Directory.Move(previousData, activeData);
                        dataMoved = true;
                    }
                }

                committed = true;
            }
            catch (Exception installError)
            {
                try
                {
                    if (dataMoved)
                    {
                        string activeData = Path.Combine(targetDirectory, "data");
                        string previousData = Path.Combine(backupDirectory, "data");
                        if (Directory.Exists(activeData) && !Directory.Exists(previousData))
                        {
                            Directory.Move(activeData, previousData);
                        }
                    }
                    if (preparedInstallActivated && Directory.Exists(targetDirectory))
                    {
                        Directory.Delete(targetDirectory, true);
                    }
                    if (previousInstallMoved &&
                        Directory.Exists(backupDirectory) &&
                        !Directory.Exists(targetDirectory))
                    {
                        Directory.Move(backupDirectory, targetDirectory);
                    }
                }
                catch (Exception rollbackError)
                {
                    throw new AggregateException(
                        "Встановлення не вдалося, а попередню версію не вдалося повністю відновити.",
                        installError,
                        rollbackError
                    );
                }
                throw;
            }
            finally
            {
                TryDeleteDirectory(preparedDirectory);
                if (committed) TryDeleteDirectory(backupDirectory);
            }
        }

        private static void ValidatePayloadRoot(string stagingDirectory)
        {
            foreach (string entryPath in Directory.GetFileSystemEntries(stagingDirectory))
            {
                string name = Path.GetFileName(entryPath);
                bool allowed =
                    String.Equals(name, ApplicationExeName, StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(name, "extension", StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(name, "_docs", StringComparison.OrdinalIgnoreCase);
                if (!allowed)
                {
                    throw new InvalidDataException(
                        "Пакет містить неочікуваний файл або папку: " + name
                    );
                }
            }

            if (!File.Exists(Path.Combine(stagingDirectory, ApplicationExeName)))
            {
                throw new InvalidDataException("Пакет не містить EXE-файл програми.");
            }
        }

        private static void CopyDirectory(string sourceDirectory, string destinationDirectory)
        {
            Directory.CreateDirectory(destinationDirectory);
            foreach (string sourceFile in Directory.GetFiles(sourceDirectory))
            {
                File.Copy(
                    sourceFile,
                    Path.Combine(destinationDirectory, Path.GetFileName(sourceFile)),
                    true
                );
            }
            foreach (string childDirectory in Directory.GetDirectories(sourceDirectory))
            {
                CopyDirectory(
                    childDirectory,
                    Path.Combine(destinationDirectory, Path.GetFileName(childDirectory))
                );
            }
        }

        private static void WriteInstallInformation(string targetDirectory)
        {
            string text =
                DisplayName + Environment.NewLine +
                "Build: " + BuildVersion + Environment.NewLine +
                "Installed: " + DateTimeOffset.Now.ToString("O") + Environment.NewLine +
                "Program: " + Path.Combine(targetDirectory, ApplicationExeName) + Environment.NewLine +
                "Data: " + Path.Combine(targetDirectory, "data") + Environment.NewLine +
                "Server-side JavaScript is packaged inside the executable." + Environment.NewLine;
            File.WriteAllText(
                Path.Combine(targetDirectory, "install-info.txt"),
                text,
                new UTF8Encoding(false)
            );
        }

        private static void CreateShortcuts(string targetDirectory)
        {
            string applicationPath = Path.Combine(targetDirectory, ApplicationExeName);
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string startMenu = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                "QuLISTA"
            );
            Directory.CreateDirectory(startMenu);

            CreateShortcut(
                Path.Combine(desktop, DisplayName + ".lnk"),
                applicationPath,
                "",
                targetDirectory,
                DisplayName
            );
            CreateShortcut(
                Path.Combine(startMenu, DisplayName + ".lnk"),
                applicationPath,
                "",
                targetDirectory,
                DisplayName
            );
            CreateShortcut(
                Path.Combine(startMenu, DisplayName + " — локально.lnk"),
                applicationPath,
                "--local",
                targetDirectory,
                DisplayName + " — локальний режим"
            );
            CreateShortcut(
                Path.Combine(startMenu, DisplayName + " — копіювати ключ.lnk"),
                applicationPath,
                "--copy-key",
                targetDirectory,
                DisplayName + " — копіювати мережевий ключ"
            );
            CreateShortcut(
                Path.Combine(startMenu, DisplayName + " — зупинити.lnk"),
                applicationPath,
                "--stop",
                targetDirectory,
                DisplayName + " — зупинити сервер"
            );
        }

        private static void CreateShortcut(
            string shortcutPath,
            string targetPath,
            string arguments,
            string workingDirectory,
            string description
        )
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            object shell = Activator.CreateInstance(shellType);
            object shortcut = null;
            try
            {
                shortcut = shellType.InvokeMember(
                    "CreateShortcut",
                    BindingFlags.InvokeMethod,
                    null,
                    shell,
                    new object[] { shortcutPath }
                );
                Type shortcutType = shortcut.GetType();
                shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                shortcutType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
                shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDirectory });
                shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                shortcutType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath + ",0" });
                shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
            }
            finally
            {
                if (shortcut != null && System.Runtime.InteropServices.Marshal.IsComObject(shortcut))
                {
                    System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shortcut);
                }
                if (shell != null && System.Runtime.InteropServices.Marshal.IsComObject(shell))
                {
                    System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell);
                }
            }
        }

        private static void TryDeleteDirectory(string directory)
        {
            try
            {
                if (Directory.Exists(directory)) Directory.Delete(directory, true);
            }
            catch
            {
                // Temporary installer cleanup is best-effort.
            }
        }
    }
}
