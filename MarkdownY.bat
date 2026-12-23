@echo off
set "BASE_DIR=%~dp0"
if exist "%BASE_DIR%MarkdownY.exe" (
    if "%~1"=="" (
        start "" "%BASE_DIR%MarkdownY.exe"
    ) else (
        start "" "%BASE_DIR%MarkdownY.exe" "%~1"
    )
) else (
    if "%~1"=="" (
        wscript.exe "%BASE_DIR%MarkdownY.vbs"
    ) else (
        wscript.exe "%BASE_DIR%MarkdownY.vbs" "%~1"
    )
)
