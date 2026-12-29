// expandPlaylist.js
// 引入 Axios 库，用于发送 HTTP 请求
const axios = require("axios");
// 引入 Node.js 的文件系统模块，用于读写文件
const fs = require("fs");

// —— 请改成你的浏览器扫码登录后的 cookie —— //
const COOKIE = ""; 

// 设置 API 的基础地址
// 指向本地运行的网易云 API 服务（通常是 NETEASE-MUSIC-API 等项目）
const API_BASE = "http://localhost:3000"; // 本地 API 服务

// 改成你要扩展的歌单 ID
const PLAYLIST_ID = 1;

// 定义一个暂停函数，用于控制请求频率
// ms: 暂停的毫秒数
async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 创建 axios 实例，带上 cookie
// 实例会预先设置好基础 URL 和请求头
const client = axios.create({
  baseURL: API_BASE,
  headers: { Cookie: COOKIE }
});

//// 主函数，使用 async 声明，表示内部有异步操作
async function main() {
  try {
    console.log("🎵 读取原歌单中...");

    // 发送 GET 请求获取歌单所有歌曲
    // await: 等待请求完成，获取响应结果
    const playlistRes = await client.get("/playlist/track/all", {
      params: { id: PLAYLIST_ID, limit: 1000 }//limit:限制返回数量
    });

    // 从响应数据中提取歌曲列表
    const tracks = playlistRes.data.songs;
    console.log(`✅ 原歌单歌曲数：${tracks.length}`);

    // 提取专辑 ID（去重）
    // 使用 Set 数据结构，自动去重
    const albumIdSet = new Set();

    //遍历所有歌曲
    tracks.forEach(track => {
    //防御性编程检查是否有信息
      if (track.al && track.al.id) albumIdSet.add(track.al.id);
    });
    console.log(`💿 涉及专辑数：${albumIdSet.size}`);

    //获取所有专辑歌曲
    const { isBackingTrack } = await import('./docs/expand.mjs');
    const allSongIdSet = new Set(tracks.map(song => song.id));
    let index = 1;

    //遍历专辑ID集合 
    for (const albumId of albumIdSet) {
      console.log(`📀 [${index}/${albumIdSet.size}] 拉取专辑 ${albumId}`);
      //获取专辑详情
      const albumRes = await client.get("/album", { params: { id: albumId } });
      //提取专辑中的歌曲
      const songs = albumRes.data.songs || [];
      //将专辑中所有歌曲的 ID 添加到集合
      songs.filter(song => !isBackingTrack(song)).forEach(song => allSongIdSet.add(song.id));
      index++;
      await sleep(300); // 防止请求太快
    }

    console.log(`🎶 扩展后歌曲总数：${allSongIdSet.size}`);

    // —— 创建新歌单 —— //
    const newPlaylistName = "扩展歌单";
    console.log(`➕ 创建新歌单：${newPlaylistName}`);

    //发送POST请求创建新歌单
    const createRes = await client.post("/playlist/create", null, {
      params: { name: newPlaylistName, privacy: 0 } // privacy: 0 公开, 10 私密
    });

    //获取新创建歌单ID
    const newPlaylistId = createRes.data.id;
    console.log(`✅ 新歌单 ID：${newPlaylistId}`);

    // —— 批量添加歌曲 —— //
    const songIds = Array.from(allSongIdSet);
    console.log(`➕ 添加 ${songIds.length} 首歌曲到新歌单...`);

    //分批次添加
    const chunkSize = 100; // 网易云接口每次添加不超过 100 首
    for (let i = 0; i < songIds.length; i += chunkSize) {
      const chunk = songIds.slice(i, i + chunkSize);
      await client.post("/playlist/tracks", null, {
        params: { op: "add", pid: newPlaylistId, tracks: chunk.join(",") }
      });
      console.log(`   ✅ 已添加 ${i + chunk.length} / ${songIds.length}`);
      await sleep(500); // 避免接口过快
    }

    // —— 保存备份文件 —— //
    //创建结果对象
    const result = {
      sourcePlaylistId: PLAYLIST_ID,
      totalSongs: allSongIdSet.size,
      newPlaylistId,
      songIds
    };
    //保存为JSON文件
    fs.writeFileSync("expanded_playlist.json", JSON.stringify(result, null, 2));
    //保存为txt文件
    fs.writeFileSync("expanded_playlist.txt", songIds.join("\n"));

    console.log("🎉 扩展完成！");
    console.log(" - expanded_playlist.json");
    console.log(" - expanded_playlist.txt");

  } catch (err) {
    console.error("❌ 脚本出错：", err.response?.data || err.message);
  }
}

main();
