# KaTeX 0.19.1（内置静态资源）

- 来源：官方 npm registry <https://registry.npmjs.org/katex>（版本 0.19.1）
- 下载：<https://registry.npmjs.org/katex/-/katex-0.19.1.tgz>
- 上游：<https://github.com/KaTeX/KaTeX>、<https://katex.org>
- 校验值：dist.integrity = `sha512-jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi+of0/YeOy15lDgRhKvr5614uRrEfA==`；SHA-1 `ba2685811cdbffc54dfb7d55bd440c6cc6bb8795`；SHA-256 `24da5a599eb2fcede2e270b99a6ff48bca816beecc95feeb84e8cccbd1bb34fd`
- 许可证：MIT，Copyright (c) 2013-2020 Khan Academy and other contributors；全文见同目录 `LICENSE`。
- 内容：原样取自包内 `package/LICENSE`、`package/dist/katex.min.js`、`package/dist/katex.min.css`、`package/dist/fonts/`（60 个 ttf/woff/woff2，覆盖 CSS 引用的全部字体），未改动。
- 更新：下载官方 `katex-0.19.1.tgz` 后运行 `node scripts/katex-vendor.mjs --tgz <tgz> --version 0.19.1 --integrity <sha512> --write`；脚本用系统 `tar -xOf` 只读指定条目，先核对 SHA-512、package.json、JS、字体和许可，失败不替换旧文件；完成后运行 `npm run sync-plugin`。`--from <目录>` 仅用于只读比较。
