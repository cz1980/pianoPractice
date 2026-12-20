@echo off
setlocal
rem Build PianoEngine.exe (VST3 host + low latency WASAPI output) with MSVC Build Tools.
rem Sets compiler include/lib paths directly (avoids vcvars/reg.exe).
set "HERE=%~dp0"
set "ROOT=%HERE%..\.."
set "MSVC=C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC\14.44.35207"
set "WINSDK=C:\Program Files (x86)\Windows Kits\10"
set "SDKVER=10.0.26100.0"
set "PATH=%MSVC%\bin\Hostx64\x64;%PATH%"
set "INCLUDE=%MSVC%\include;%WINSDK%\Include\%SDKVER%\ucrt;%WINSDK%\Include\%SDKVER%\um;%WINSDK%\Include\%SDKVER%\shared;%WINSDK%\Include\%SDKVER%\winrt;%WINSDK%\Include\%SDKVER%\cppwinrt"
set "LIB=%MSVC%\lib\x64;%WINSDK%\Lib\%SDKVER%\ucrt\x64;%WINSDK%\Lib\%SDKVER%\um\x64"
set "SDK=%HERE%..\vst3sdk"
if not exist "%HERE%obj" mkdir "%HERE%obj"
cl /nologo /std:c++17 /utf-8 /O2 /MT /EHsc /DNDEBUG /D_CRT_SECURE_NO_WARNINGS /W3 /MP ^
  /I "%HERE%src" /I "%HERE%third_party\asiosdk" /I "%SDK%" ^
  /Fo"%HERE%obj\\" /Fe"%HERE%PianoEngine.exe" ^
  "%HERE%src\main.cpp" "%HERE%src\vst_host.cpp" "%HERE%src\wasapi_out.cpp" "%HERE%src\asio_out.cpp" "%HERE%src\midi_in.cpp" ^
  "%SDK%\pluginterfaces\base\funknown.cpp" ^
  "%SDK%\pluginterfaces\base\coreiids.cpp" ^
  "%SDK%\pluginterfaces\base\ustring.cpp" ^
  "%SDK%\pluginterfaces\base\conststringtable.cpp" ^
  "%SDK%\public.sdk\source\vst\vstinitiids.cpp" ^
  "%SDK%\public.sdk\source\vst\hosting\hostclasses.cpp" ^
  "%SDK%\public.sdk\source\vst\hosting\eventlist.cpp" ^
  "%SDK%\public.sdk\source\vst\hosting\parameterchanges.cpp" ^
  "%SDK%\public.sdk\source\vst\hosting\pluginterfacesupport.cpp" ^
  "%SDK%\public.sdk\source\vst\hosting\module.cpp" ^
  "%SDK%\public.sdk\source\vst\hosting\module_win32.cpp" ^
  "%SDK%\public.sdk\source\vst\utility\stringconvert.cpp" ^
  "%SDK%\public.sdk\source\common\commonstringconvert.cpp" ^
  "%SDK%\public.sdk\source\common\memorystream.cpp" ^
  "%SDK%\public.sdk\source\common\readfile.cpp" ^
  ole32.lib oleaut32.lib uuid.lib shell32.lib winmm.lib avrt.lib user32.lib advapi32.lib ^
  /link /SUBSYSTEM:CONSOLE /OPT:REF /OPT:ICF
exit /b %ERRORLEVEL%
