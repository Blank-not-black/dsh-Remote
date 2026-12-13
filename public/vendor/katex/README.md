# KaTeX 0.19.1（内置静态资源）

- 来源：官方 npm registry <https://registry.npmjs.org/katex/latest>（latest 稳定版 0.19.1）
- 下载：<https://registry.npmjs.org/katex/-/katex-0.19.1.tgz>
- 上游：<https://github.com/KaTeX/KaTeX>、<https://katex.org>
- 校验值：`dist.integrity` = `sha512-jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi+of0/YeOy15lDgRhKvr5614uRrEfA==`；SHA-1 `ba2685811cdbffc54dfb7d55bd440c6cc6bb8795`；SHA-256 `24da5a599eb2fcede2e270b99a6ff48bca816beecc95feeb84e8cccbd1bb34fd`
- 许可证：MIT，Copyright (c) 2013-2020 Khan Academy and other contributors；全文见同目录 `LICENSE`。
- 内容：原样取自包内 `package/LICENSE`、`package/dist/katex.min.js`、`package/dist/katex.min.css`、`package/dist/fonts/`（60 个 ttf/woff/woff2，覆盖 CSS 引用的全部字体），未改动。
- 更新：查 `latest` 的稳定非预览版本，下载其 `dist.tarball` 并核对 `dist.integrity`，仅解出上述路径；然后运行 `node --test tests/katex-vendor.test.js` 和 `npm run sync-plugin`。
