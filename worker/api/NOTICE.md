# 上游来源

此目录中的接口模块和请求辅助代码取自 [NeteaseCloudMusicApiBackup](https://github.com/nooblong/NeteaseCloudMusicApiBackup) 4.25.0，并为歌单扩展工具做了精简和调整。原项目版权归 Binaryify 所有，原始 MIT 条款见 [LICENSE](LICENSE)。

只保留登录、歌单、曲目、专辑和推荐相关操作。相似歌曲、相似歌单、歌手热门歌曲分别复用上述版本的 `simi_song`、`simi_playlist`、`artist_top_song` 模块。查询这些推荐候选时只使用匿名请求，不携带扫码登录凭证。

用户主动开启排除项时，使用当前登录会话按需读取最近播放与听歌排行（`record_recent_song`、`user_record`）、红心歌曲（`likelist`）或收藏专辑（`album_sublist`）。这些模块来自同一版本。接口只返回筛选所需的去重编号和数据是否有缺失，不提供完整听歌历史。

此版本使用 Worker 内置的 fetch，按会话接收设备标识，不读取设备标识清单，不接受客户端指定代理或上游地址。此处的许可声明适用于在此复用的上游代码。
