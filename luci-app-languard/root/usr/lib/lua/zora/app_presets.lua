-- zora/app_presets.lua — curated CN + global application presets
--
-- Keeps narrow app-specific subdomains separate from shared vendor CDN roots
-- so apps do not steal each other's traffic.

return {
	version = 5,
	presets = {
		-- Social & Community
		{
			name = "微信",
			class = "social",
			aliases = { "wechat", "weixin" },
			hosts = {
				"weixin.qq.com", "wechat.com", "servicewechat.com", "tenpay.com",
				"mmbiz.qpic.cn", "wx.qlogo.cn", "wx.gtimg.com",
				"wxsnsdy.tc.qq.com", "vweixinf.tc.qq.com", "finder.video.qq.com",
				"wxapp.tc.qq.com", "short.weixin.qq.com", "long.weixin.qq.com",
				"szextshort.weixin.qq.com", "szminorshort.weixin.qq.com", "extshort.weixin.qq.com",
			},
		},
		{
			name = "小红书",
			class = "social",
			aliases = { "xiaohongshu", "xhs" },
			hosts = {
				"xiaohongshu.com", "xhscdn.com", "xhscdn.net", "xhslink.com",
				"xiaohongshu.net", "redbook.com", "ci.xiaohongshu.com",
				"sns-video-bd.xhscdn.com", "sns-video-hw.xhscdn.com",
				"sns-video-al.xhscdn.com", "sns-video-qc.xhscdn.com",
				"xhsimg.com",
			},
		},
		{
			name = "QQ",
			class = "social",
			aliases = { "qq" },
			hosts = { "im.qq.com", "qzone.qq.com", "mail.qq.com", "qqmail.com", "qlogo.cn", "url.cn", "tenpay.qq.com" },
		},
		{
			name = "微博",
			class = "social",
			aliases = { "weibo" },
			hosts = { "weibo.com", "weibo.cn", "weibocdn.com", "sinaimg.cn", "t.cn" },
		},
		{
			name = "知乎",
			class = "social",
			aliases = { "zhihu" },
			hosts = { "zhihu.com", "zhimg.com" },
		},
		{
			name = "豆瓣",
			class = "social",
			aliases = { "douban" },
			hosts = { "douban.com", "doubanio.com", "douban.fm" },
		},
		{
			name = "百度贴吧/百度",
			class = "social",
			aliases = { "baidu", "tieba" },
			hosts = { "baidu.com", "bdimg.com", "bdstatic.com", "tieba.com" },
		},
		{
			name = "虎扑",
			class = "social",
			aliases = { "hupu" },
			hosts = { "hupu.com", "hoopchina.com.cn" },
		},
		{
			name = "NGA",
			class = "social",
			aliases = { "nga" },
			hosts = { "nga.cn", "ngabbs.com", "178.com" },
		},
		{
			name = "V2EX",
			class = "social",
			aliases = { "v2ex" },
			hosts = { "v2ex.com" },
		},
		{
			name = "Linux.do",
			class = "social",
			aliases = { "linuxdo" },
			hosts = { "linux.do" },
		},
		{
			name = "NodeSeek",
			class = "social",
			aliases = { "nodeseek" },
			hosts = { "nodeseek.com" },
		},
		{
			name = "Telegram",
			class = "social",
			aliases = { "telegram" },
			hosts = { "telegram.org", "t.me", "tdesktop.com", "telegra.ph", "telesco.pe", "telegram-cdn.org" },
		},
		{
			name = "Discord",
			class = "social",
			aliases = { "discord" },
			hosts = { "discord.com", "discordapp.com", "discordapp.net", "discord.gg", "discord.media" },
		},
		{
			name = "X (Twitter)",
			class = "social",
			aliases = { "twitter", "x" },
			hosts = { "x.com", "twitter.com", "twimg.com", "t.co" },
		},
		{
			name = "Instagram",
			class = "social",
			aliases = { "instagram" },
			hosts = { "instagram.com", "cdninstagram.com" },
		},
		{
			name = "Facebook",
			class = "social",
			aliases = { "facebook", "messenger" },
			hosts = { "facebook.com", "fbcdn.net", "messenger.com" },
		},
		{
			name = "WhatsApp",
			class = "social",
			aliases = { "whatsapp" },
			hosts = { "whatsapp.com", "whatsapp.net" },
		},
		{
			name = "Reddit",
			class = "social",
			aliases = { "reddit" },
			hosts = { "reddit.com", "redd.it", "redditmedia.com", "redditstatic.com" },
		},

		-- Video & Live
		{
			name = "抖音",
			class = "video",
			aliases = { "douyin" },
			hosts = {
				"douyin.com", "douyincdn.com", "douyinpic.com", "douyinvod.com",
				"douyinstatic.com", "iesdouyin.com", "amemv.com", "aweme.snssdk.com",
				"ixigua.com",
			},
		},
		{
			name = "哔哩哔哩",
			class = "video",
			aliases = { "bilibili", "bilibili-cdn", "bilibili2", "bilibili-game" },
			hosts = {
				"bilibili.com", "bilivideo.com", "bilivideo.cn", "bilivideo.net",
				"hdslb.com", "hdslb.net", "hdslb.org",
				"biliapi.net", "biliapi.com", "biliimg.com", "b23.tv",
				"acgvideo.com", "biligame.com",
				"szbdyd.com", "mcdn.bilivideo.cn", "edge.mountaintoys.cn",
				"mountaintoys.cn", "kuiniuca.com", "gala.convection.cn",
				"toshiba-zxcv.com",
			},
		},
		{
			name = "快手",
			class = "video",
			aliases = { "kuaishou" },
			hosts = { "kuaishou.com", "yximgs.com", "gifshow.com", "kwimgs.com", "inkuai.com", "kwaicdn.com" },
		},
		{
			name = "腾讯视频",
			class = "video",
			aliases = { "tencent-video", "vqq", "wetv" },
			hosts = { "v.qq.com", "video.qq.com", "puui.qpic.cn", "wetv.vip" },
		},
		{
			name = "爱奇艺",
			class = "video",
			aliases = { "iqiyi", "gitv" },
			hosts = { "iqiyi.com", "iqiyipic.com", "71.am", "qy.net", "gitv.tv" },
		},
		{
			name = "优酷",
			class = "video",
			aliases = { "youku" },
			hosts = { "youku.com", "ykimg.com", "cibntv.net" },
		},
		{
			name = "芒果TV",
			class = "video",
			aliases = { "mgtv", "hunantv" },
			hosts = { "mgtv.com", "hunantv.com", "hitv.com" },
		},
		{
			name = "虎牙直播",
			class = "video",
			aliases = { "huya" },
			hosts = { "huya.com", "msstatic.com" },
		},
		{
			name = "斗鱼直播",
			class = "video",
			aliases = { "douyu" },
			hosts = { "douyu.com", "douyucdn.cn" },
		},
		{
			name = "YouTube",
			class = "video",
			aliases = { "youtube" },
			hosts = { "youtube.com", "googlevideo.com", "ytimg.com", "youtu.be", "youtube-nocookie.com" },
		},
		{
			name = "Netflix",
			class = "video",
			aliases = { "netflix" },
			hosts = { "netflix.com", "nflxvideo.net", "nflximg.net", "nflxso.net", "nflxext.com" },
		},
		{
			name = "Disney+",
			class = "video",
			aliases = { "disney", "bamtech" },
			hosts = { "disneyplus.com", "bamgrid.com", "dssott.com" },
		},
		{
			name = "Prime Video",
			class = "video",
			aliases = { "primevideo" },
			hosts = { "primevideo.com", "aiv-cdn.net", "pv-cdn.net" },
		},
		{
			name = "Apple TV+",
			class = "video",
			aliases = { "appletv", "apple-tv", "apple-tvplus" },
			hosts = { "tv.apple.com", "hls.itunes.apple.com" },
		},
		{
			name = "Twitch",
			class = "video",
			aliases = { "twitch" },
			hosts = { "twitch.tv", "ttvnw.net", "jtvnw.net" },
		},
		{
			name = "TikTok",
			class = "video",
			aliases = { "tiktok" },
			hosts = { "tiktok.com", "tiktokcdn.com", "tiktokv.com", "musical.ly" },
		},

		-- Shopping & Lifestyle
		{
			name = "淘宝/天猫",
			class = "shopping",
			aliases = { "taobao", "tmall", "1688" },
			hosts = { "taobao.com", "tmall.com", "tbcdn.cn", "taobaocdn.com", "tb.cn", "etao.com", "1688.com" },
		},
		{
			name = "闲鱼",
			class = "shopping",
			aliases = { "xianyu", "goofish" },
			hosts = { "goofish.com", "xianyu.mobi" },
		},
		{
			name = "京东",
			class = "shopping",
			aliases = { "jd" },
			hosts = { "jd.com", "360buyimg.com", "jd.hk", "3.cn" },
		},
		{
			name = "拼多多",
			class = "shopping",
			aliases = { "pinduoduo", "pdd" },
			hosts = { "pinduoduo.com", "yangkeduo.com", "pddpic.com", "pddugc.com" },
		},
		{
			name = "支付宝",
			class = "shopping",
			aliases = { "alipay" },
			hosts = { "alipay.com", "alipayobjects.com", "alipaydns.com", "mybank.cn" },
		},
		{
			name = "美团/点评",
			class = "shopping",
			aliases = { "meituan", "dianping" },
			hosts = { "meituan.com", "meituan.net", "dpfile.com", "dianping.com", "sankuai.com" },
		},
		{
			name = "饿了么",
			class = "shopping",
			aliases = { "eleme" },
			hosts = { "ele.me", "elemecdn.com" },
		},
		{
			name = "高德地图",
			class = "shopping",
			aliases = { "amap", "autonavi" },
			hosts = { "amap.com", "autonavi.com", "is.autonavi.com" },
		},
		{
			name = "滴滴出行",
			class = "shopping",
			aliases = { "didi" },
			hosts = { "didiglobal.com", "udache.com", "didistatic.com", "xiaojukeji.com" },
		},
		{
			name = "得物",
			class = "shopping",
			aliases = { "dewu", "poizon" },
			hosts = { "dewu.com", "poizon.com", "shizhuang-inc.com" },
		},
		{
			name = "携程/去哪儿",
			class = "shopping",
			aliases = { "ctrip", "qunar" },
			hosts = { "ctrip.com", "c-ctrip.com", "qunar.com", "qunarzz.com" },
		},
		{
			name = "12306",
			class = "shopping",
			aliases = { "12306" },
			hosts = { "12306.cn" },
		},
		{
			name = "顺丰速运",
			class = "shopping",
			aliases = { "sf-express" },
			hosts = { "sf-express.com" },
		},
		{
			name = "山姆/盒马",
			class = "shopping",
			aliases = { "samsclub", "freshhippo" },
			hosts = { "samsclub.cn", "freshhippo.com" },
		},

		-- Music & Audio
		{
			name = "网易云音乐",
			class = "music",
			aliases = { "netease-music", "163music" },
			hosts = { "music.163.com", "music.126.net" },
		},
		{
			name = "QQ音乐",
			class = "music",
			aliases = { "qqmusic", "kugou", "kuwo", "tencent-tme" },
			hosts = { "y.qq.com", "qqmusic.qq.com", "stream.qqmusic.qq.com", "kg.qq.com", "kugou.com", "kuwo.cn" },
		},
		{
			name = "汽水音乐",
			class = "music",
			aliases = { "qishui" },
			hosts = { "qishui.com" },
		},
		{
			name = "喜马拉雅",
			class = "music",
			aliases = { "ximalaya" },
			hosts = { "ximalaya.com", "xmcdn.com" },
		},
		{
			name = "小宇宙",
			class = "music",
			aliases = { "xiaoyuzhou" },
			hosts = { "xiaoyuzhoufm.com", "xyzcdn.net" },
		},
		{
			name = "Apple Music",
			class = "music",
			aliases = { "apple-music" },
			hosts = { "music.apple.com", "audio-ssl.itunes.apple.com" },
		},
		{
			name = "Spotify",
			class = "music",
			aliases = { "spotify" },
			hosts = { "spotify.com", "scdn.co", "spotifycdn.com", "pscdn.co" },
		},
		{
			name = "番茄小说",
			class = "music",
			aliases = { "fqnovel" },
			hosts = { "fqnovel.com", "fqnovelpic.com", "qznovelvod.com", "changdunovel.com" },
		},

		-- Work & Collaboration
		{
			name = "飞书",
			class = "work",
			aliases = { "feishu", "lark", "lark-global" },
			hosts = { "feishu.cn", "feishucdn.com", "larksuite.com", "larkoffice.com", "larksuitecdn.com" },
		},
		{
			name = "企业微信",
			class = "work",
			aliases = { "wecom", "wxwork" },
			hosts = { "work.weixin.qq.com", "wecom.work" },
		},
		{
			name = "钉钉",
			class = "work",
			aliases = { "dingtalk" },
			hosts = { "dingtalk.com", "dingtalkapps.com", "ddurl.to", "laiwang.com" },
		},
		{
			name = "腾讯会议",
			class = "work",
			aliases = { "wemeet", "tencent-meeting" },
			hosts = { "meeting.tencent.com", "wemeet.tencent.com", "voovmeeting.com" },
		},
		{
			name = "WPS/金山文档",
			class = "work",
			aliases = { "wps", "kdocs" },
			hosts = { "wps.cn", "wps.com", "kdocs.cn", "qwps.cn" },
		},
		{
			name = "Notion",
			class = "work",
			aliases = { "notion" },
			hosts = { "notion.so", "notion.site", "notion-static.com" },
		},
		{
			name = "Slack",
			class = "work",
			aliases = { "slack" },
			hosts = { "slack.com", "slack-edge.com", "slack-imgs.com", "slackb.com" },
		},
		{
			name = "Zoom",
			class = "work",
			aliases = { "zoom" },
			hosts = { "zoom.us", "zoomgov.com" },
		},
		{
			name = "Webex",
			class = "work",
			aliases = { "webex" },
			hosts = { "webex.com", "wbx2.com" },
		},

		-- AI Assistants
		{
			name = "ChatGPT",
			class = "ai",
			aliases = { "openai", "chatgpt" },
			hosts = { "openai.com", "chatgpt.com", "oaistatic.com", "oaiusercontent.com" },
		},
		{
			name = "Claude",
			class = "ai",
			aliases = { "anthropic", "claude" },
			hosts = { "claude.ai", "anthropic.com", "claudeusercontent.com" },
		},
		{
			name = "Gemini",
			class = "ai",
			aliases = { "google-gemini", "gemini", "google-deepmind" },
			hosts = {
				"gemini.google.com", "bard.google.com", "generativelanguage.googleapis.com",
				"aistudio.google.com", "ai.studio", "aicode.googleapis.com",
				"daily-cloudcode-pa.googleapis.com", "robinfrontend-pa.googleapis.com",
			},
		},
		{
			name = "DeepSeek",
			class = "ai",
			aliases = { "deepseek" },
			hosts = { "deepseek.com" },
		},
		{
			name = "豆包",
			class = "ai",
			aliases = { "doubao", "bytedance-ai-!cn", "cici" },
			hosts = { "doubao.com", "coze.cn", "coze.com" },
		},
		{
			name = "Kimi",
			class = "ai",
			aliases = { "kimi", "moonshot" },
			hosts = { "moonshot.cn", "kimi.ai", "kimi.com" },
		},
		{
			name = "通义千问",
			class = "ai",
			aliases = { "qianwen", "tongyi" },
			hosts = { "qianwen.com", "tongyi.aliyun.com", "dashscope.aliyuncs.com" },
		},
		{
			name = "腾讯元宝",
			class = "ai",
			aliases = { "yuanbao" },
			hosts = { "yuanbao.tencent.com" },
		},
		{
			name = "Perplexity",
			class = "ai",
			aliases = { "perplexity" },
			hosts = { "perplexity.ai" },
		},
		{
			name = "Cursor",
			class = "ai",
			aliases = { "cursor" },
			hosts = { "cursor.sh", "cursor.com" },
		},
		{
			name = "GitHub Copilot",
			class = "ai",
			aliases = { "github-copilot", "copilot" },
			hosts = { "githubcopilot.com", "copilot-proxy.githubusercontent.com" },
		},
		{
			name = "HuggingFace",
			class = "ai",
			aliases = { "huggingface" },
			hosts = { "hf.co", "huggingface.co", "hf.space" },
		},

		-- Cloud & Downloads
		{
			name = "百度网盘",
			class = "cloud",
			aliases = { "baidunetdisk", "baidupan" },
			hosts = { "pan.baidu.com", "pcs.baidu.com", "baidupcs.com" },
		},
		{
			name = "阿里云盘",
			class = "cloud",
			aliases = { "aliyundrive", "alipan", "aliyun-drive" },
			hosts = { "alipan.com", "aliyundrive.com", "aliyundrive.net" },
		},
		{
			name = "夸克",
			class = "cloud",
			aliases = { "quark" },
			hosts = { "quark.cn" },
		},
		{
			name = "115网盘",
			class = "cloud",
			aliases = { "115" },
			hosts = { "115.com", "115cdn.com" },
		},
		{
			name = "123云盘",
			class = "cloud",
			aliases = { "123pan" },
			hosts = { "123pan.com", "123pan.cn" },
		},
		{
			name = "迅雷",
			class = "cloud",
			aliases = { "xunlei" },
			hosts = { "xunlei.com", "sandai.net" },
		},
		{
			name = "iCloud",
			class = "cloud",
			aliases = { "icloud", "icloudprivaterelay" },
			hosts = { "icloud.com", "icloud-content.com", "apple-cloudkit.com" },
		},
		{
			name = "OneDrive",
			class = "cloud",
			aliases = { "onedrive" },
			hosts = { "onedrive.live.com", "1drv.ms", "sharepoint.com" },
		},
		{
			name = "Dropbox",
			class = "cloud",
			aliases = { "dropbox" },
			hosts = { "dropbox.com", "dropboxusercontent.com" },
		},
		{
			name = "HomeLab / NAS",
			class = "cloud",
			aliases = { "qnap", "homeassistant" },
			hosts = {
				"myqnapcloud.io", "qnap.com", "home-assistant.io", "nabucasa.com",
				"hacs.xyz", "immich.cloud", "meethue.com", "tplinkcloud.com.cn",
			},
		},

		-- Games
		{
			name = "王者荣耀",
			class = "game",
			aliases = { "honorofkings", "smoba" },
			hosts = { "pvp.qq.com", "smoba.qq.com" },
			ports = { { proto = "udp", dport = "10010-10100" } },
		},
		{
			name = "和平精英",
			class = "game",
			aliases = { "gameforpeace" },
			hosts = { "gp.qq.com" },
			ports = { { proto = "udp", dport = "10000-10009" } },
		},
		{
			name = "米哈游/原神/崩铁",
			class = "game",
			aliases = { "mihoyo", "hoyoverse", "yuanshen", "mihoyo-cn" },
			hosts = { "mihoyo.com", "hoyoverse.com", "yuanshen.com", "bhsr.com", "bh3.com", "hoyolab.com" },
		},
		{
			name = "英雄联盟/无畏契约",
			class = "game",
			aliases = { "riot", "leagueoflegends", "valorant" },
			hosts = { "lol.qq.com", "riotgames.com", "playvalorant.com", "leagueoflegends.com" },
		},
		{
			name = "Steam",
			class = "game",
			aliases = { "steam" },
			hosts = {
				"steampowered.com", "steamcommunity.com", "steamstatic.com",
				"steamserver.net", "steamcontent.com", "valvesoftware.com", "clngaa.com",
			},
		},
		{
			name = "Xbox",
			class = "game",
			aliases = { "xbox" },
			hosts = { "xbox.com", "xboxlive.com", "gamepass.com" },
		},
		{
			name = "PlayStation",
			class = "game",
			aliases = { "playstation" },
			hosts = { "playstation.com", "playstation.net", "sonyentertainmentnetwork.com" },
		},
		{
			name = "Nintendo",
			class = "game",
			aliases = { "nintendo" },
			hosts = { "nintendo.com", "nintendo.net" },
		},

		-- Developer & OS
		{
			name = "GitHub",
			class = "dev",
			aliases = { "github" },
			hosts = { "github.com", "githubusercontent.com", "githubassets.com", "ghcr.io", "github.io" },
		},
		{
			name = "npm",
			class = "dev",
			aliases = { "npmjs", "npm" },
			hosts = { "npmjs.org", "npmjs.com" },
		},
		{
			name = "Docker",
			class = "dev",
			aliases = { "docker" },
			hosts = { "docker.com", "docker.io", "dockerhub.com", "quay.io" },
		},
		{
			name = "Homebrew",
			class = "dev",
			aliases = { "homebrew" },
			hosts = { "brew.sh" },
		},
		{
			name = "Apple 系统更新",
			class = "dev",
			aliases = { "apple-update" },
			hosts = {
				"swscan.apple.com", "swcdn.apple.com", "swdist.apple.com", "mesu.apple.com",
				"updates-http.cdn-apple.com", "updates.cdn-apple.com",
				"mensura.cdn-apple.com", "courier.push.apple.com", "radar-api.apple.com",
				"gg.apple.com", "gs.apple.com",
			},
		},
	},
}
