# 第三方组件与许可声明 / Third-Party Notices

JMComic Desk 是独立的桌面应用，**不包含也不修改** [JMComic-Crawler-Python](https://github.com/hect0x7/JMComic-Crawler-Python) 的源代码。
下载能力通过其发布在 PyPI 的 `jmcomic` 包获得，并在打包时由 PyInstaller 一并封装进 `engine/` 目录。

本仓库源码直接依赖或随发布包分发的第三方组件如下（版本以 `engine/requirements.txt`、`package.json`、`src-tauri/Cargo.toml` 及锁文件为准）：

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| [jmcomic](https://github.com/hect0x7/JMComic-Crawler-Python) | 漫画解析、图片下载与解密 | MIT |
| [img2pdf](https://gitlab.mister-muffin.de/josch/img2pdf) | PDF 导出 | LGPL-3.0 |
| [curl_cffi](https://github.com/lexiforest/curl_cffi) | HTTP 客户端 | MIT |
| [pikepdf](https://github.com/pikepdf/pikepdf) | PDF 加密（依赖） | MPL-2.0 |
| [Pillow](https://python-pillow.org/) | 图片处理（依赖） | MIT-CMU / HPND |
| [PyYAML](https://pyyaml.org/) | 配置解析（依赖） | MIT |
| [PyInstaller](https://pyinstaller.org/) | 打包 Python 引擎 | GPL-2.0-or-later（含打包例外条款） |
| [Tauri](https://tauri.app/) | 桌面外壳 | MIT / Apache-2.0 |
| [React](https://react.dev/)、[Phosphor Icons](https://phosphoricons.com/) 等 | 前端界面 | MIT |

其他间接依赖的许可信息请参阅各自发行包。

## jmcomic（MIT License）

分发包含 `jmcomic` 的二进制发布包时，需保留以下版权与许可声明：

```text
MIT License

Copyright (c) 2023 hect0x7

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
