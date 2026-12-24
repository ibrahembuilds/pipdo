// Who made these programs and which version they are. Windows and virus scanners show and read this.
using System.Reflection;

[assembly: AssemblyCompany("Pipdo")]
[assembly: AssemblyProduct("Pipdo")]
[assembly: AssemblyCopyright("Copyright (c) 2026 Pipdo contributors. MIT License. https://pipdo.site")]
[assembly: AssemblyVersion("0.4.0.0")]
[assembly: AssemblyFileVersion("0.4.0.0")]
[assembly: AssemblyInformationalVersion("0.4.0")]
#if HELPER
[assembly: AssemblyTitle("Pipdo screen helper")]
[assembly: AssemblyDescription("Lets Pipdo see and use the windows you ask it to use")]
#else
// Without this .NET skips the large pictures in our icon.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]
[assembly: AssemblyTitle("Pipdo")]
[assembly: AssemblyDescription("Free, open-source AI assistant that uses your PC with you")]
#endif
