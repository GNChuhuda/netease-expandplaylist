# 上游来源

此目录中的接口模块和请求辅助代码取自 [NeteaseCloudMusicApiBackup](https://github.com/nooblong/NeteaseCloudMusicApiBackup) 4.25.0，并为本机歌单工具做了精简和调整。原项目版权归 Binaryify 所有，原始 MIT 条款见 [LICENSE](LICENSE)。

只保留登录、歌单、曲目和专辑相关操作。此版本用 Node.js 内置 fetch 发送请求，不读取设备标识清单，不把登录信息写入磁盘，也不接受客户端指定代理或上游地址。此处的许可声明适用于在此复用的上游代码。
