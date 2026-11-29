import { prepareDesktopPackage } from "./scripts/prepare-desktop-package.mjs";
import { fileURLToPath } from "node:url";

const desktopIcon = fileURLToPath(new URL("./web/assets/landing/local-mark.ico", import.meta.url));

export default {
  packagerConfig: {
    asar: false,
    ...(process.env.DAGUAN_ELECTRON_ZIP_DIR ? { electronZipDir: process.env.DAGUAN_ELECTRON_ZIP_DIR } : {}),
    executableName: "DaguanMath",
    icon: desktopIcon,
    appBundleId: "com.daguan.math-local",
    ignore: [
      /^\/data(?:\/|$)/i,
      /^\/design(?:\/|$)/i,
      /^\/(?:_shot|work)(?:\/|$)/i,
      /(?:^|[/\\])[^/\\]+\.bak(?:[^/\\]*)$/i,
      /^\/(?:\.dockerignore|\.gitattributes|\.gitignore|\.zcodeignore)$/i,
      /^\/(?!README\.md$|CHANGELOG\.md$)[^/]+\.md$/i,
      /(?:^|[/\\])\.git(?:[/\\]|$)/i,
      /(?:^|[/\\])\.github(?:[/\\]|$)/i,
      /(?:^|[/\\])\.(?:agents|codex)(?:[/\\]|$)/i,
      /(?:^|[/\\])android(?:[/\\]|$)/i,
      /(?:^|[/\\])docs(?:[/\\]|$)/i,
      /(?:^|[/\\])test(?:[/\\]|$)/i,
      /^\/tools\/(?!(?:build-exam-truth\.mjs|build-search-index\.mjs|exam-number-truth\.json|exam-number-overrides\.json|pinyin-aliases\.json)$)/i,
      /(?:^|[/\\])scripts(?:[/\\]|$)/i,
      /(?:^|[/\\])packaging(?:[/\\]|$)/i,
      /(?:^|[/\\])sync-extension(?:[/\\]|$)/i,
      /(?:^|[/\\])deploy(?:[/\\]|$)/i,
      /(?:^|[/\\])_source\.tar\.gz$/i,
      /(?:^|[/\\])(?:\.build|dist|out|\.runtime)(?:[/\\]|$)/i,
      /(?:^|[/\\])web[/\\]ui-preview(?:[/\\]|$)/i,
      /(?:^|[/\\])web[/\\]index-.*-backup\.html$/i,
      /(?:^|[/\\])交接文档-本地题库与UI设计\.md$/,
      /(?:^|[/\\])(?:安装大观园数学题库|启动本地题库(?:-Docker)?)\.cmd$/,
    ],
    afterCopy: [(buildPath, _electronVersion, _platform, _arch, callback) => {
      prepareDesktopPackage(buildPath).then(() => callback(), callback);
    }],
  },
  makers: [
    {
      name: "@electron-forge/maker-squirrel",
      platforms: ["win32"],
      config: {
        name: process.env.DAGUAN_SQUIRREL_NAME || "DaguanMathDesktop",
        authors: "Evan26Ma",
        description: "Windows 本地数学题库学习应用",
        setupExe: process.env.DAGUAN_SQUIRREL_SETUP_EXE || "DaguanMathDesktop-Setup.exe",
        setupIcon: desktopIcon,
      },
    },
  ],
};
