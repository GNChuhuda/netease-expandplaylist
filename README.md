# <font color="#555555">Node.js </font>实现<font color="#FF4500">网易云歌单</font>自动扩展：从单曲到整张专辑一键生成<font color="#1E90FF">扩展歌单</font>
### 💡 灵感来源
这个功能的灵感源于我平时使用网易云音乐时的体验：  
我们常常会自己创建歌单，收集喜欢的单曲，但这些**单曲背后往往对应整张专辑**。  
<font color="#1E90FF" >每当想一次性沉浸在多张专辑的音乐中时，总需要手动去查找、切换，非常耗时。</font>

于是我想到：如果能有一个功能，**根据已有歌单自动生成包含单曲对应整张专辑的扩展歌单**，那就舒服了。

---

### 🛠 实现过程
为了实现这个想法，我选择了使用开源的网易云 API：  
[https://github.com/nooblong/NeteaseCloudMusicApiBackup](https://github.com/nooblong/NeteaseCloudMusicApiBackup)  

- 我编写了脚本，全程借助 **ChatGPT** 逐步实现功能。  （**脚本在最后面**）
- 在配置环境和调试过程中，遇到了一些问题，也不断碰壁，但通过 AI 的帮助逐步解决。  
- 最终，脚本成功实现了自动扩展歌单的功能，并支持生成备份文件。  

完整博客请参考 [https://blog.csdn.net/qq_51717489/article/details/157478291?spm=1001.2014.3001.5501](https://blog.csdn.net/qq_51717489/article/details/157478291?spm=1001.2014.3001.5501)