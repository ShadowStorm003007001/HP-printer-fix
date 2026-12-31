@echo off
rem 纸序打印助手构建脚本（无需 Visual Studio；使用 Windows 自带 .NET Framework 4 C# 编译器）
setlocal
cd /d "%~dp0"
if not exist bin mkdir bin
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo csc.exe not found: %CSC%
  exit /b 1
)
"%CSC%" /nologo /target:exe /optimize+ /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /out:bin\ZhixuPrint.exe src\print\ZhixuPrint.cs
if errorlevel 1 (
  echo ZhixuPrint build FAILED
  exit /b 1
)
echo ZhixuPrint built: bin\ZhixuPrint.exe
endlocal