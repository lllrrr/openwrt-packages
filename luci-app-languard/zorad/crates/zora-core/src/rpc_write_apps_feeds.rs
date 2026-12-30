//! M3A Write RPCs for AppID signatures/presets, Feed CRUD + Refresh, and Selfcheck Fix
//! (`appdel`, `appseed`, `sigadd`, `sigdel`, `sigrestore`, `feedadd`, `feeddel`, `feedset`,
//! `feedrefresh`, `fix`) as `impl ZoraDispatcher` methods with 1:1 v3 Lua parity.
//!
//! Non-negotiable router safety invariants:
//! - Never runs `fw4 reload` or `dnsmasq restart`.
//! - Never blocks any IP/CIDR listed in `trusted_proxies.json`.
//! - Always honors persistent `domains.json.allow` exemptions when rendering dnsmasq files.
//! - Enforces SSRF protection (`validate_external_url`) and upload path-traversal guards
//!   (`resolve_safe_child_path`) with a 32 MiB download cap, 20,000 IP / 250,000 domain item cap, and anti-shrink guard.
//! - Writes all dnsmasq-readable files atomically with LF line endings and mode `0644`.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::net::{Ipv4Addr, Ipv6Addr};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::params::{param_bool, param_i64, param_str, param_usize};
use crate::rpc::{json_id_opt, val_u64, ZoraDispatcher};
use crate::state::{format_local_day, now_unix_secs, read_string_bounded, read_uci_option};
use crate::write_util::{
    append_evlog, coalesce_v4_ranges, coalesce_v6_ranges, http_download_to_file,
    is_trusted_proxy_target, load_trusted_proxy_cidrs, parse_v4_cidr_range, parse_v6_cidr_range,
    read_json_object_fresh, resolve_safe_child_path, resolve_safe_existing_child_path,
    run_cmd_bounded, try_read_json_object_fresh, validate_external_url, write_json_atomic,
    write_text_atomic, MAX_DOMAINS_JSON_RW_BYTES,
};

const MAX_FEED_BYTES: u64 = 32 * 1024 * 1024;
const MAX_FEED_ITEMS: usize = 20_000;
const MAX_DOMAIN_FEED_ITEMS: usize = 250_000;
const MAX_FEED_ALLOW_ITEMS: usize = 2_000;
const MAX_APP_LEARNED_IPS: usize = 512;
const PRESET_VER: u64 = 6;
const NORM_VER: u64 = 1;

const COMMON_TLDS: &[&str] = &[
    "com", "net", "org", "cn", "io", "edu", "gov", "co", "tv", "me",
];

const RESERVED_V4_BASES: &[Ipv4Addr] = &[
    Ipv4Addr::new(0, 0, 0, 0),
    Ipv4Addr::new(10, 0, 0, 0),
    Ipv4Addr::new(100, 64, 0, 0),
    Ipv4Addr::new(127, 0, 0, 0),
    Ipv4Addr::new(169, 254, 0, 0),
    Ipv4Addr::new(172, 16, 0, 0),
    Ipv4Addr::new(192, 168, 0, 0),
    Ipv4Addr::new(224, 0, 0, 0),
    Ipv4Addr::new(240, 0, 0, 0),
];

const URLPACK_VALID_CLASSES: &[&str] = &[
    "social", "video", "shopping", "music", "work", "ai", "cloud", "game", "dev",
];

struct AppPreset {
    name: &'static str,
    class: &'static str,
    aliases: &'static [&'static str],
    hosts: &'static [&'static str],
    ports: &'static [(&'static str, &'static str)],
}

const APP_PRESETS: &[AppPreset] = &[
    // Social & Community
    AppPreset {
        name: "微信",
        class: "social",
        aliases: &["wechat", "weixin"],
        hosts: &[
            "weixin.qq.com",
            "wechat.com",
            "servicewechat.com",
            "tenpay.com",
            "mmbiz.qpic.cn",
            "wx.qlogo.cn",
            "wx.gtimg.com",
            "wxsnsdy.tc.qq.com",
            "vweixinf.tc.qq.com",
            "finder.video.qq.com",
            "wxapp.tc.qq.com",
            "short.weixin.qq.com",
            "long.weixin.qq.com",
            "szextshort.weixin.qq.com",
            "szminorshort.weixin.qq.com",
            "extshort.weixin.qq.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "小红书",
        class: "social",
        aliases: &["xiaohongshu", "xhs"],
        hosts: &[
            "xiaohongshu.com",
            "xhscdn.com",
            "xhscdn.net",
            "xhslink.com",
            "xiaohongshu.net",
            "redbook.com",
            "ci.xiaohongshu.com",
            "sns-video-bd.xhscdn.com",
            "sns-video-hw.xhscdn.com",
            "sns-video-al.xhscdn.com",
            "sns-video-qc.xhscdn.com",
            "xhsimg.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "QQ",
        class: "social",
        aliases: &["qq"],
        hosts: &[
            "im.qq.com",
            "qzone.qq.com",
            "mail.qq.com",
            "qqmail.com",
            "qlogo.cn",
            "url.cn",
            "tenpay.qq.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "微博",
        class: "social",
        aliases: &["weibo"],
        hosts: &["weibo.com", "weibo.cn", "weibocdn.com", "sinaimg.cn", "t.cn"],
        ports: &[],
    },
    AppPreset {
        name: "知乎",
        class: "social",
        aliases: &["zhihu"],
        hosts: &["zhihu.com", "zhimg.com"],
        ports: &[],
    },
    AppPreset {
        name: "豆瓣",
        class: "social",
        aliases: &["douban"],
        hosts: &["douban.com", "doubanio.com", "douban.fm"],
        ports: &[],
    },
    AppPreset {
        name: "百度贴吧/百度",
        class: "social",
        aliases: &["baidu", "tieba"],
        hosts: &["baidu.com", "bdimg.com", "bdstatic.com", "tieba.com"],
        ports: &[],
    },
    AppPreset {
        name: "虎扑",
        class: "social",
        aliases: &["hupu"],
        hosts: &["hupu.com", "hoopchina.com.cn"],
        ports: &[],
    },
    AppPreset {
        name: "NGA",
        class: "social",
        aliases: &["nga"],
        hosts: &["nga.cn", "ngabbs.com", "178.com"],
        ports: &[],
    },
    AppPreset {
        name: "V2EX",
        class: "social",
        aliases: &["v2ex"],
        hosts: &["v2ex.com"],
        ports: &[],
    },
    AppPreset {
        name: "Linux.do",
        class: "social",
        aliases: &["linuxdo"],
        hosts: &["linux.do"],
        ports: &[],
    },
    AppPreset {
        name: "NodeSeek",
        class: "social",
        aliases: &["nodeseek"],
        hosts: &["nodeseek.com"],
        ports: &[],
    },
    AppPreset {
        name: "Telegram",
        class: "social",
        aliases: &["telegram"],
        hosts: &[
            "telegram.org",
            "t.me",
            "tdesktop.com",
            "telegra.ph",
            "telesco.pe",
            "telegram-cdn.org",
        ],
        ports: &[],
    },
    AppPreset {
        name: "Discord",
        class: "social",
        aliases: &["discord"],
        hosts: &[
            "discord.com",
            "discordapp.com",
            "discordapp.net",
            "discord.gg",
            "discord.media",
        ],
        ports: &[],
    },
    AppPreset {
        name: "X (Twitter)",
        class: "social",
        aliases: &["twitter", "x"],
        hosts: &["x.com", "twitter.com", "twimg.com", "t.co"],
        ports: &[],
    },
    AppPreset {
        name: "Instagram",
        class: "social",
        aliases: &["instagram"],
        hosts: &["instagram.com", "cdninstagram.com"],
        ports: &[],
    },
    AppPreset {
        name: "Facebook",
        class: "social",
        aliases: &["facebook", "messenger"],
        hosts: &["facebook.com", "fbcdn.net", "messenger.com"],
        ports: &[],
    },
    AppPreset {
        name: "WhatsApp",
        class: "social",
        aliases: &["whatsapp"],
        hosts: &["whatsapp.com", "whatsapp.net"],
        ports: &[],
    },
    AppPreset {
        name: "Reddit",
        class: "social",
        aliases: &["reddit"],
        hosts: &["reddit.com", "redd.it", "redditmedia.com", "redditstatic.com"],
        ports: &[],
    },
    // Video & Live
    AppPreset {
        name: "抖音",
        class: "video",
        aliases: &["douyin"],
        hosts: &[
            "douyin.com",
            "douyincdn.com",
            "douyinpic.com",
            "douyinvod.com",
            "douyinstatic.com",
            "iesdouyin.com",
            "amemv.com",
            "aweme.snssdk.com",
            "ixigua.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "哔哩哔哩",
        class: "video",
        aliases: &["bilibili", "bilibili-cdn", "bilibili2", "bilibili-game"],
        hosts: &[
            "bilibili.com",
            "bilivideo.com",
            "bilivideo.cn",
            "bilivideo.net",
            "hdslb.com",
            "hdslb.net",
            "hdslb.org",
            "biliapi.net",
            "biliapi.com",
            "biliimg.com",
            "b23.tv",
            "acgvideo.com",
            "biligame.com",
            "szbdyd.com",
            "mcdn.bilivideo.cn",
            "edge.mountaintoys.cn",
            "mountaintoys.cn",
            "kuiniuca.com",
            "gala.convection.cn",
            "toshiba-zxcv.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "快手",
        class: "video",
        aliases: &["kuaishou"],
        hosts: &[
            "kuaishou.com",
            "yximgs.com",
            "gifshow.com",
            "kwimgs.com",
            "inkuai.com",
            "kwaicdn.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "腾讯视频",
        class: "video",
        aliases: &["tencent-video", "vqq", "wetv"],
        hosts: &["v.qq.com", "video.qq.com", "puui.qpic.cn", "wetv.vip"],
        ports: &[],
    },
    AppPreset {
        name: "爱奇艺",
        class: "video",
        aliases: &["iqiyi", "gitv"],
        hosts: &["iqiyi.com", "iqiyipic.com", "71.am", "qy.net", "gitv.tv"],
        ports: &[],
    },
    AppPreset {
        name: "优酷",
        class: "video",
        aliases: &["youku"],
        hosts: &["youku.com", "ykimg.com", "cibntv.net"],
        ports: &[],
    },
    AppPreset {
        name: "芒果TV",
        class: "video",
        aliases: &["mgtv", "hunantv"],
        hosts: &["mgtv.com", "hunantv.com", "hitv.com"],
        ports: &[],
    },
    AppPreset {
        name: "虎牙直播",
        class: "video",
        aliases: &["huya"],
        hosts: &["huya.com", "msstatic.com"],
        ports: &[],
    },
    AppPreset {
        name: "斗鱼直播",
        class: "video",
        aliases: &["douyu"],
        hosts: &["douyu.com", "douyucdn.cn"],
        ports: &[],
    },
    AppPreset {
        name: "YouTube",
        class: "video",
        aliases: &["youtube"],
        hosts: &[
            "youtube.com",
            "googlevideo.com",
            "ytimg.com",
            "youtu.be",
            "youtube-nocookie.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "Netflix",
        class: "video",
        aliases: &["netflix"],
        hosts: &[
            "netflix.com",
            "nflxvideo.net",
            "nflximg.net",
            "nflxso.net",
            "nflxext.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "Disney+",
        class: "video",
        aliases: &["disney", "bamtech"],
        hosts: &["disneyplus.com", "bamgrid.com", "dssott.com"],
        ports: &[],
    },
    AppPreset {
        name: "Prime Video",
        class: "video",
        aliases: &["primevideo"],
        hosts: &["primevideo.com", "aiv-cdn.net", "pv-cdn.net"],
        ports: &[],
    },
    AppPreset {
        name: "Apple TV+",
        class: "video",
        aliases: &["appletv", "apple-tv", "apple-tvplus"],
        hosts: &["tv.apple.com", "hls.itunes.apple.com"],
        ports: &[],
    },
    AppPreset {
        name: "Twitch",
        class: "video",
        aliases: &["twitch"],
        hosts: &["twitch.tv", "ttvnw.net", "jtvnw.net"],
        ports: &[],
    },
    AppPreset {
        name: "TikTok",
        class: "video",
        aliases: &["tiktok"],
        hosts: &["tiktok.com", "tiktokcdn.com", "tiktokv.com", "musical.ly"],
        ports: &[],
    },
    // Shopping & Lifestyle
    AppPreset {
        name: "淘宝/天猫",
        class: "shopping",
        aliases: &["taobao", "tmall", "1688"],
        hosts: &[
            "taobao.com",
            "tmall.com",
            "tbcdn.cn",
            "taobaocdn.com",
            "tb.cn",
            "etao.com",
            "1688.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "闲鱼",
        class: "shopping",
        aliases: &["xianyu", "goofish"],
        hosts: &["goofish.com", "xianyu.mobi"],
        ports: &[],
    },
    AppPreset {
        name: "京东",
        class: "shopping",
        aliases: &["jd"],
        hosts: &["jd.com", "360buyimg.com", "jd.hk", "3.cn"],
        ports: &[],
    },
    AppPreset {
        name: "拼多多",
        class: "shopping",
        aliases: &["pinduoduo", "pdd"],
        hosts: &["pinduoduo.com", "yangkeduo.com", "pddpic.com", "pddugc.com"],
        ports: &[],
    },
    AppPreset {
        name: "支付宝",
        class: "shopping",
        aliases: &["alipay"],
        hosts: &["alipay.com", "alipayobjects.com", "alipaydns.com", "mybank.cn"],
        ports: &[],
    },
    AppPreset {
        name: "美团/点评",
        class: "shopping",
        aliases: &["meituan", "dianping"],
        hosts: &[
            "meituan.com",
            "meituan.net",
            "dpfile.com",
            "dianping.com",
            "sankuai.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "饿了么",
        class: "shopping",
        aliases: &["eleme"],
        hosts: &["ele.me", "elemecdn.com"],
        ports: &[],
    },
    AppPreset {
        name: "高德地图",
        class: "shopping",
        aliases: &["amap", "autonavi"],
        hosts: &["amap.com", "autonavi.com", "is.autonavi.com"],
        ports: &[],
    },
    AppPreset {
        name: "滴滴出行",
        class: "shopping",
        aliases: &["didi"],
        hosts: &["didiglobal.com", "udache.com", "didistatic.com", "xiaojukeji.com"],
        ports: &[],
    },
    AppPreset {
        name: "得物",
        class: "shopping",
        aliases: &["dewu", "poizon"],
        hosts: &["dewu.com", "poizon.com", "shizhuang-inc.com"],
        ports: &[],
    },
    AppPreset {
        name: "携程/去哪儿",
        class: "shopping",
        aliases: &["ctrip", "qunar"],
        hosts: &["ctrip.com", "c-ctrip.com", "qunar.com", "qunarzz.com"],
        ports: &[],
    },
    AppPreset {
        name: "12306",
        class: "shopping",
        aliases: &["12306"],
        hosts: &["12306.cn"],
        ports: &[],
    },
    AppPreset {
        name: "顺丰速运",
        class: "shopping",
        aliases: &["sf-express"],
        hosts: &["sf-express.com"],
        ports: &[],
    },
    AppPreset {
        name: "山姆/盒马",
        class: "shopping",
        aliases: &["samsclub", "freshhippo"],
        hosts: &["samsclub.cn", "freshhippo.com"],
        ports: &[],
    },
    // Music & Audio
    AppPreset {
        name: "网易云音乐",
        class: "music",
        aliases: &["netease-music", "163music"],
        hosts: &["music.163.com", "music.126.net"],
        ports: &[],
    },
    AppPreset {
        name: "QQ音乐",
        class: "music",
        aliases: &["qqmusic", "kugou", "kuwo", "tencent-tme"],
        hosts: &[
            "y.qq.com",
            "qqmusic.qq.com",
            "stream.qqmusic.qq.com",
            "kg.qq.com",
            "kugou.com",
            "kuwo.cn",
        ],
        ports: &[],
    },
    AppPreset {
        name: "汽水音乐",
        class: "music",
        aliases: &["qishui"],
        hosts: &["qishui.com"],
        ports: &[],
    },
    AppPreset {
        name: "喜马拉雅",
        class: "music",
        aliases: &["ximalaya"],
        hosts: &["ximalaya.com", "xmcdn.com"],
        ports: &[],
    },
    AppPreset {
        name: "小宇宙",
        class: "music",
        aliases: &["xiaoyuzhou"],
        hosts: &["xiaoyuzhoufm.com", "xyzcdn.net"],
        ports: &[],
    },
    AppPreset {
        name: "Apple Music",
        class: "music",
        aliases: &["apple-music"],
        hosts: &["music.apple.com", "audio-ssl.itunes.apple.com"],
        ports: &[],
    },
    AppPreset {
        name: "Spotify",
        class: "music",
        aliases: &["spotify"],
        hosts: &["spotify.com", "scdn.co", "spotifycdn.com", "pscdn.co"],
        ports: &[],
    },
    AppPreset {
        name: "番茄小说",
        class: "music",
        aliases: &["fqnovel"],
        hosts: &[
            "fqnovel.com",
            "fqnovelpic.com",
            "qznovelvod.com",
            "changdunovel.com",
        ],
        ports: &[],
    },
    // Work & Collaboration
    AppPreset {
        name: "飞书",
        class: "work",
        aliases: &["feishu", "lark", "lark-global"],
        hosts: &[
            "feishu.cn",
            "feishucdn.com",
            "larksuite.com",
            "larkoffice.com",
            "larksuitecdn.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "企业微信",
        class: "work",
        aliases: &["wecom", "wxwork"],
        hosts: &["work.weixin.qq.com", "wecom.work"],
        ports: &[],
    },
    AppPreset {
        name: "钉钉",
        class: "work",
        aliases: &["dingtalk"],
        hosts: &["dingtalk.com", "dingtalkapps.com", "ddurl.to", "laiwang.com"],
        ports: &[],
    },
    AppPreset {
        name: "腾讯会议",
        class: "work",
        aliases: &["wemeet", "tencent-meeting"],
        hosts: &["meeting.tencent.com", "wemeet.tencent.com", "voovmeeting.com"],
        ports: &[],
    },
    AppPreset {
        name: "WPS/金山文档",
        class: "work",
        aliases: &["wps", "kdocs"],
        hosts: &["wps.cn", "wps.com", "kdocs.cn", "qwps.cn"],
        ports: &[],
    },
    AppPreset {
        name: "Notion",
        class: "work",
        aliases: &["notion"],
        hosts: &["notion.so", "notion.site", "notion-static.com"],
        ports: &[],
    },
    AppPreset {
        name: "Slack",
        class: "work",
        aliases: &["slack"],
        hosts: &["slack.com", "slack-edge.com", "slack-imgs.com", "slackb.com"],
        ports: &[],
    },
    AppPreset {
        name: "Zoom",
        class: "work",
        aliases: &["zoom"],
        hosts: &["zoom.us", "zoomgov.com"],
        ports: &[],
    },
    AppPreset {
        name: "Webex",
        class: "work",
        aliases: &["webex"],
        hosts: &["webex.com", "wbx2.com"],
        ports: &[],
    },
    // AI Assistants
    AppPreset {
        name: "ChatGPT",
        class: "ai",
        aliases: &["openai", "chatgpt"],
        hosts: &["openai.com", "chatgpt.com", "oaistatic.com", "oaiusercontent.com"],
        ports: &[],
    },
    AppPreset {
        name: "Claude",
        class: "ai",
        aliases: &["anthropic", "claude"],
        hosts: &["claude.ai", "anthropic.com", "claudeusercontent.com"],
        ports: &[],
    },
    AppPreset {
        name: "Gemini",
        class: "ai",
        aliases: &["google-gemini", "gemini", "google-deepmind"],
        hosts: &[
            "gemini.google.com",
            "bard.google.com",
            "generativelanguage.googleapis.com",
            "aistudio.google.com",
            "ai.studio",
            "aicode.googleapis.com",
            "daily-cloudcode-pa.googleapis.com",
            "robinfrontend-pa.googleapis.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "DeepSeek",
        class: "ai",
        aliases: &["deepseek"],
        hosts: &["deepseek.com"],
        ports: &[],
    },
    AppPreset {
        name: "豆包",
        class: "ai",
        aliases: &["doubao", "bytedance-ai-!cn", "cici"],
        hosts: &["doubao.com", "coze.cn", "coze.com"],
        ports: &[],
    },
    AppPreset {
        name: "Kimi",
        class: "ai",
        aliases: &["kimi", "moonshot"],
        hosts: &["moonshot.cn", "kimi.ai", "kimi.com"],
        ports: &[],
    },
    AppPreset {
        name: "通义千问",
        class: "ai",
        aliases: &["qianwen", "tongyi"],
        hosts: &["qianwen.com", "tongyi.aliyun.com", "dashscope.aliyuncs.com"],
        ports: &[],
    },
    AppPreset {
        name: "腾讯元宝",
        class: "ai",
        aliases: &["yuanbao"],
        hosts: &["yuanbao.tencent.com"],
        ports: &[],
    },
    AppPreset {
        name: "Perplexity",
        class: "ai",
        aliases: &["perplexity"],
        hosts: &["perplexity.ai"],
        ports: &[],
    },
    AppPreset {
        name: "Cursor",
        class: "ai",
        aliases: &["cursor"],
        hosts: &["cursor.sh", "cursor.com"],
        ports: &[],
    },
    AppPreset {
        name: "GitHub Copilot",
        class: "ai",
        aliases: &["github-copilot", "copilot"],
        hosts: &["githubcopilot.com", "copilot-proxy.githubusercontent.com"],
        ports: &[],
    },
    AppPreset {
        name: "HuggingFace",
        class: "ai",
        aliases: &["huggingface"],
        hosts: &["hf.co", "huggingface.co", "hf.space"],
        ports: &[],
    },
    // Cloud & Downloads
    AppPreset {
        name: "百度网盘",
        class: "cloud",
        aliases: &["baidunetdisk", "baidupan"],
        hosts: &["pan.baidu.com", "pcs.baidu.com", "baidupcs.com"],
        ports: &[],
    },
    AppPreset {
        name: "阿里云盘",
        class: "cloud",
        aliases: &["aliyundrive", "alipan", "aliyun-drive"],
        hosts: &["alipan.com", "aliyundrive.com", "aliyundrive.net"],
        ports: &[],
    },
    AppPreset {
        name: "夸克",
        class: "cloud",
        aliases: &["quark"],
        hosts: &["quark.cn"],
        ports: &[],
    },
    AppPreset {
        name: "115网盘",
        class: "cloud",
        aliases: &["115"],
        hosts: &["115.com", "115cdn.com"],
        ports: &[],
    },
    AppPreset {
        name: "123云盘",
        class: "cloud",
        aliases: &["123pan"],
        hosts: &["123pan.com", "123pan.cn"],
        ports: &[],
    },
    AppPreset {
        name: "迅雷",
        class: "cloud",
        aliases: &["xunlei"],
        hosts: &["xunlei.com", "sandai.net"],
        ports: &[],
    },
    AppPreset {
        name: "iCloud",
        class: "cloud",
        aliases: &["icloud", "icloudprivaterelay"],
        hosts: &["icloud.com", "icloud-content.com", "apple-cloudkit.com"],
        ports: &[],
    },
    AppPreset {
        name: "OneDrive",
        class: "cloud",
        aliases: &["onedrive"],
        hosts: &["onedrive.live.com", "1drv.ms", "sharepoint.com"],
        ports: &[],
    },
    AppPreset {
        name: "Dropbox",
        class: "cloud",
        aliases: &["dropbox"],
        hosts: &["dropbox.com", "dropboxusercontent.com"],
        ports: &[],
    },
    AppPreset {
        name: "HomeLab / NAS",
        class: "cloud",
        aliases: &["qnap", "homeassistant"],
        hosts: &[
            "myqnapcloud.io",
            "qnap.com",
            "home-assistant.io",
            "nabucasa.com",
            "hacs.xyz",
            "immich.cloud",
            "meethue.com",
            "tplinkcloud.com.cn",
        ],
        ports: &[],
    },
    AppPreset {
        name: "Cloudflare",
        class: "cloud",
        aliases: &["cloudflare", "cloudflare-cn", "cloudflare-ipfs"],
        hosts: &[
            "one.one.one.one",
            "one.one.one",
            "cloudflare-dns.com",
            "dns.cloudflare.com",
            "cloudflare.com",
            "cloudflarewarp.com",
            "cloudflarestatus.com",
            "dash.cloudflare.com",
            "time.cloudflare.com",
            "workers.dev",
            "pages.dev",
            "r2.cloudflarestorage.com",
        ],
        ports: &[],
    },
    // Games
    AppPreset {
        name: "王者荣耀",
        class: "game",
        aliases: &["honorofkings", "smoba"],
        hosts: &["pvp.qq.com", "smoba.qq.com"],
        ports: &[("udp", "10010-10100")],
    },
    AppPreset {
        name: "和平精英",
        class: "game",
        aliases: &["gameforpeace"],
        hosts: &["gp.qq.com"],
        ports: &[("udp", "10000-10009")],
    },
    AppPreset {
        name: "米哈游/原神/崩铁",
        class: "game",
        aliases: &["mihoyo", "hoyoverse", "yuanshen", "mihoyo-cn"],
        hosts: &[
            "mihoyo.com",
            "hoyoverse.com",
            "yuanshen.com",
            "bhsr.com",
            "bh3.com",
            "hoyolab.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "英雄联盟/无畏契约",
        class: "game",
        aliases: &["riot", "leagueoflegends", "valorant"],
        hosts: &[
            "lol.qq.com",
            "riotgames.com",
            "playvalorant.com",
            "leagueoflegends.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "Steam",
        class: "game",
        aliases: &["steam"],
        hosts: &[
            "steampowered.com",
            "steamcommunity.com",
            "steamstatic.com",
            "steamserver.net",
            "steamcontent.com",
            "valvesoftware.com",
            "clngaa.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "Xbox",
        class: "game",
        aliases: &["xbox"],
        hosts: &["xbox.com", "xboxlive.com", "gamepass.com"],
        ports: &[],
    },
    AppPreset {
        name: "PlayStation",
        class: "game",
        aliases: &["playstation"],
        hosts: &[
            "playstation.com",
            "playstation.net",
            "sonyentertainmentnetwork.com",
        ],
        ports: &[],
    },
    AppPreset {
        name: "Nintendo",
        class: "game",
        aliases: &["nintendo"],
        hosts: &["nintendo.com", "nintendo.net"],
        ports: &[],
    },
    // Developer & OS
    AppPreset {
        name: "GitHub",
        class: "dev",
        aliases: &["github"],
        hosts: &[
            "github.com",
            "githubusercontent.com",
            "githubassets.com",
            "ghcr.io",
            "github.io",
        ],
        ports: &[],
    },
    AppPreset {
        name: "npm",
        class: "dev",
        aliases: &["npmjs", "npm"],
        hosts: &["npmjs.org", "npmjs.com"],
        ports: &[],
    },
    AppPreset {
        name: "Docker",
        class: "dev",
        aliases: &["docker"],
        hosts: &["docker.com", "docker.io", "dockerhub.com", "quay.io"],
        ports: &[],
    },
    AppPreset {
        name: "Homebrew",
        class: "dev",
        aliases: &["homebrew"],
        hosts: &["brew.sh"],
        ports: &[],
    },
    AppPreset {
        name: "Apple 系统更新",
        class: "dev",
        aliases: &["apple-update"],
        hosts: &[
            "swscan.apple.com",
            "swcdn.apple.com",
            "swdist.apple.com",
            "mesu.apple.com",
            "updates-http.cdn-apple.com",
            "updates.cdn-apple.com",
            "mensura.cdn-apple.com",
            "courier.push.apple.com",
            "radar-api.apple.com",
            "gg.apple.com",
            "gs.apple.com",
        ],
        ports: &[],
    },
];

// ---------- JSON Response Helpers ----------

fn ok_resp(mut fields: Map<String, Value>) -> Value {
    fields.insert("success".to_string(), Value::Bool(true));
    fields.insert("running".to_string(), Value::Bool(true));
    Value::Object(fields)
}

fn err_resp(msg: impl Into<String>) -> Value {
    json!({
        "success": false,
        "running": true,
        "error": msg.into(),
    })
}

fn trim_lc(s: &str) -> String {
    s.trim().to_ascii_lowercase()
}

fn val_str(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn val_bool(v: Option<&Value>) -> bool {
    v.and_then(|x| x.as_bool()).unwrap_or(false)
}

fn has_truthy_feed(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Null) | None => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(_)) => true,
        _ => false,
    }
}

fn feed_id_str(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

// ---------- IP / CIDR / Domain Validation Helpers ----------

fn normalize_ip(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 43 {
        return None;
    }
    if let Some((base, plen_s)) = s.split_once('/') {
        let plen = plen_s.parse::<u8>().ok()?;
        if let Ok(v4) = base.parse::<Ipv4Addr>() {
            if plen <= 32 {
                return Some(format!("{v4}/{plen}"));
            }
            return None;
        }
        if base.contains(':') {
            if let Ok(v6) = base.parse::<Ipv6Addr>() {
                if plen <= 128 {
                    return Some(format!("{v6}/{plen}"));
                }
            }
        }
        return None;
    }
    if let Ok(v4) = s.parse::<Ipv4Addr>() {
        return Some(v4.to_string());
    }
    if s.contains(':') {
        if let Ok(v6) = s.parse::<Ipv6Addr>() {
            return Some(v6.to_string());
        }
    }
    None
}

fn cidr_match_v4(ip: Ipv4Addr, cidr: &str) -> bool {
    let (net_s, bits) = match cidr.split_once('/') {
        Some((n, b)) => match b.parse::<u32>() {
            Ok(v) if v <= 32 => (n, v),
            _ => return false,
        },
        None => (cidr, 32),
    };
    let Ok(net) = net_s.parse::<Ipv4Addr>() else {
        return false;
    };
    if bits == 0 {
        return true;
    }
    let mask = u32::MAX << (32 - bits);
    (u32::from(ip) & mask) == (u32::from(net) & mask)
}

fn is_skip_v4_octets(a: u8, b: u8) -> bool {
    a == 0
        || a == 10
        || a == 127
        || a >= 224
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 169 && b == 254)
        || (a == 100 && (64..=127).contains(&b))
}

fn is_private_v4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 10
        || a == 127
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 169 && b == 254)
}

fn feed_skip_ip(norm: &str) -> bool {
    let (addr, plen) = match norm.split_once('/') {
        Some((a, p)) => (a, p.parse::<u8>().ok()),
        None => (norm, None),
    };
    if let Ok(v4) = addr.parse::<Ipv4Addr>() {
        let [a, b, _, _] = v4.octets();
        if is_skip_v4_octets(a, b) {
            return true;
        }
        if let Some(p) = plen {
            if p == 0 {
                return true;
            }
            for &reserved in RESERVED_V4_BASES {
                if cidr_match_v4(reserved, norm) {
                    return true;
                }
            }
        }
        return false;
    }
    if let Ok(v6) = addr.parse::<Ipv6Addr>() {
        if plen == Some(0) {
            return true;
        }
        if v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() {
            return true;
        }
        let segs = v6.segments();
        let s0 = segs[0];
        if (0xfe80..=0xfebf).contains(&s0) || (0xfc00..=0xfdff).contains(&s0) || s0 >= 0xff00 {
            return true;
        }
        let z1_4 = segs[0] == 0 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0;
        let z1_5 = z1_4 && segs[4] == 0;
        let z1_6 = z1_5 && segs[5] == 0;
        let is_v4_embed = (z1_5 && segs[5] == 0xffff)
            || z1_6
            || (z1_4 && segs[4] == 0xffff && segs[5] == 0)
            || (segs[0] == 0x0064
                && segs[1] == 0xff9b
                && segs[2] == 0
                && segs[3] == 0
                && segs[4] == 0
                && segs[5] == 0);
        if is_v4_embed {
            let a = (segs[6] >> 8) as u8;
            let b = (segs[6] & 0xff) as u8;
            if is_skip_v4_octets(a, b) {
                return true;
            }
        }
    }
    false
}

fn is_domain_token(tok: &str) -> bool {
    if tok.len() < 4 || tok.len() > 253 || !tok.contains('.') || tok.contains("..") {
        return false;
    }
    let bytes = tok.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'.' || *b == b'-')
    {
        return false;
    }
    if bytes.iter().all(|b| b.is_ascii_digit() || *b == b'.') {
        return false;
    }
    let Some((_, tld)) = tok.rsplit_once('.') else {
        return false;
    };
    if tld.len() < 2 || tld.len() > 24 || !tld.bytes().all(|b| b.is_ascii_alphabetic()) {
        return false;
    }
    !(tok.ends_with(".lan")
        || tok.ends_with(".local")
        || tok.ends_with(".arpa")
        || tok.ends_with(".localhost"))
}

fn match_suffix<'a>(map: &'a Map<String, Value>, domain: &str) -> Option<&'a str> {
    if map.is_empty() || domain.is_empty() {
        return None;
    }
    let lc = domain.to_ascii_lowercase();
    let mut cur = lc.as_str();
    while !cur.is_empty() {
        if let Some((k, _)) = map.get_key_value(cur) {
            return Some(k.as_str());
        }
        match cur.find('.') {
            Some(dot) => cur = &cur[dot + 1..],
            None => break,
        }
    }
    None
}

// ---------- App Signature Validation & Normalization ----------

fn norm_proto(p: &str) -> Option<String> {
    let lc = trim_lc(p);
    if lc.is_empty() || lc == "tcp" || lc == "udp" {
        Some(lc)
    } else {
        None
    }
}

fn valid_dport(dp: &str) -> Option<String> {
    let s = dp.trim();
    if s.is_empty() {
        return Some(String::new());
    }
    if let Some((lo_s, hi_s)) = s.split_once('-') {
        let lo = lo_s.parse::<u32>().ok()?;
        let hi = hi_s.parse::<u32>().ok()?;
        if (1..=65535).contains(&lo) && (1..=65535).contains(&hi) && lo <= hi {
            return Some(format!("{lo}-{hi}"));
        }
        return None;
    }
    let n = s.parse::<u32>().ok()?;
    if (1..=65535).contains(&n) {
        Some(n.to_string())
    } else {
        None
    }
}

fn valid_sig_host(raw: &str) -> Option<String> {
    let trimmed = trim_lc(raw);
    if trimmed.is_empty() {
        return Some(String::new());
    }
    if trimmed.len() > 253
        || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f)
    {
        return None;
    }
    if trimmed.contains('.') {
        let body = trimmed.strip_prefix("*.").unwrap_or(&trimmed);
        if body.is_empty() {
            return None;
        }
        for label in body.split('.') {
            if label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            {
                return None;
            }
        }
        return Some(trimmed);
    }
    if trimmed.len() < 4
        || COMMON_TLDS.contains(&trimmed.as_str())
        || trimmed.starts_with('-')
        || trimmed.ends_with('-')
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return None;
    }
    Some(trimmed)
}

fn valid_sig_ip(raw: &str) -> Result<String, &'static str> {
    let s = raw.trim();
    if s.is_empty() {
        return Ok(String::new());
    }
    let norm = normalize_ip(s).ok_or("invalid ip")?;
    if norm.contains(':') {
        return Err("invalid ip");
    }
    let base_ip = if let Some((b, plen_s)) = norm.split_once('/') {
        let plen = plen_s.parse::<u8>().map_err(|_| "invalid ip")?;
        if !(1..=32).contains(&plen) {
            return Err("invalid ip");
        }
        b
    } else {
        norm.as_str()
    };
    let v4 = base_ip.parse::<Ipv4Addr>().map_err(|_| "invalid ip")?;
    if v4.octets()[0] == 0 || is_private_v4(v4) {
        return Err("invalid ip");
    }
    Ok(norm)
}

fn sig_usable(host: &str, ip: &str, dport: &str, cls: &str) -> bool {
    if !host.is_empty() || !ip.is_empty() {
        return true;
    }
    if dport.is_empty() || cls != "game" {
        return false;
    }
    for part in dport.split(|c: char| !c.is_ascii_digit()) {
        if let Ok(n) = part.parse::<u32>() {
            if matches!(n, 80 | 443 | 8080) {
                return false;
            }
        }
    }
    true
}

fn sig_key_obj(sg: &Map<String, Value>) -> String {
    format!(
        "{}|{}|{}|{}|{}",
        val_str(sg.get("host")),
        val_str(sg.get("proto")),
        val_str(sg.get("dport")),
        val_str(sg.get("dict")),
        val_str(sg.get("ip")),
    )
}

fn sig_key_lc(sg: &Map<String, Value>) -> String {
    format!(
        "{}|{}|{}|{}|{}",
        val_str(sg.get("host")).to_ascii_lowercase(),
        val_str(sg.get("proto")),
        val_str(sg.get("dport")),
        val_str(sg.get("dict")),
        val_str(sg.get("ip")),
    )
}

fn sig_excl_key(sg: &Map<String, Value>) -> String {
    let host = trim_lc(&val_str(sg.get("host")));
    let host = host.trim_end_matches('.');
    let proto = trim_lc(&val_str(sg.get("proto")));
    let dport = trim_lc(&val_str(sg.get("dport")));
    let dict = trim_lc(&val_str(sg.get("dict")));
    let ip = trim_lc(&val_str(sg.get("ip")));
    if !host.is_empty() && dport.is_empty() && dict.is_empty() && ip.is_empty() {
        return host.to_string();
    }
    format!("{host}|{proto}|{dport}|{dict}|{ip}")
}

fn dedup_sigs(sigs: Vec<Value>) -> Vec<Value> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut clean: Vec<Value> = Vec::with_capacity(sigs.len());
    for sg in sigs {
        let Some(obj) = sg.as_object() else { continue };
        let k = sig_key_obj(obj);
        if let Some(&pos) = seen.get(&k) {
            if val_bool(obj.get("manual")) {
                if let Some(prev) = clean[pos].as_object_mut() {
                    prev.insert("manual".to_string(), Value::Bool(true));
                }
            }
        } else {
            seen.insert(k, clean.len());
            clean.push(sg);
        }
    }
    clean
}

fn excluded_to_set(val: Option<&Value>) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    if let Some(arr) = val.and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(s) = item.as_str() {
                let k = trim_lc(s);
                if !k.is_empty() && k != "||||" {
                    set.insert(k);
                }
            }
        }
    }
    set
}

fn set_excluded_field(app: &mut Map<String, Value>, set: &BTreeSet<String>) {
    if set.is_empty() {
        app.remove("excluded");
    } else {
        app.insert(
            "excluded".to_string(),
            Value::Array(set.iter().map(|s| Value::String(s.clone())).collect()),
        );
    }
}

fn make_sig_val(proto: &str, dport: &str, host: &str, ip: &str, manual: bool) -> Value {
    let mut m = Map::new();
    m.insert("proto".to_string(), Value::String(proto.to_string()));
    m.insert("dport".to_string(), Value::String(dport.to_string()));
    m.insert("host".to_string(), Value::String(host.to_string()));
    if !ip.is_empty() {
        m.insert("ip".to_string(), Value::String(ip.to_string()));
    }
    m.insert("dict".to_string(), Value::String(String::new()));
    if manual {
        m.insert("manual".to_string(), Value::Bool(true));
    }
    Value::Object(m)
}

fn normalize_apps_doc(doc: &mut Map<String, Value>) {
    let seq = val_u64(doc.get("seq"));
    doc.insert("seq".to_string(), Value::from(seq));
    let raw_apps = doc
        .remove("apps")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();

    let mut by_name: HashMap<String, usize> = HashMap::new();
    let mut uniq: Vec<Value> = Vec::with_capacity(raw_apps.len());
    for mut item in raw_apps {
        let Some(obj) = item.as_object_mut() else {
            continue;
        };
        let name = val_str(obj.get("name"));
        let lc = name.to_ascii_lowercase();
        let sigs = obj
            .remove("sigs")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        if let Some(&pos) = by_name.get(&lc) {
            if let Some(m) = uniq[pos].as_object_mut() {
                if has_truthy_feed(m.get("feed")) && !has_truthy_feed(obj.get("feed")) {
                    m.insert("name".to_string(), Value::String(name));
                    if let Some(cls) = obj.get("class").cloned() {
                        m.insert("class".to_string(), cls);
                    }
                    m.remove("feed");
                }
                let mut merged = m
                    .remove("sigs")
                    .and_then(|v| v.as_array().cloned())
                    .unwrap_or_default();
                merged.extend(sigs);
                m.insert("sigs".to_string(), Value::Array(dedup_sigs(merged)));
            }
        } else {
            obj.insert("sigs".to_string(), Value::Array(dedup_sigs(sigs)));
            by_name.insert(lc, uniq.len());
            uniq.push(item);
        }
    }
    doc.insert("apps".to_string(), Value::Array(uniq));
    doc.insert("_norm_ver".to_string(), Value::from(NORM_VER));
}

fn find_app_idx_ci(apps: &[Value], cname: &str) -> Option<usize> {
    let lc = cname.to_ascii_lowercase();
    let mut ci_idx = None;
    for (i, a) in apps.iter().enumerate() {
        let Some(name) = a.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        if name == cname {
            return Some(i);
        }
        if ci_idx.is_none() && name.to_ascii_lowercase() == lc {
            ci_idx = Some(i);
        }
    }
    ci_idx
}

fn seed_presets_in_doc(doc: &mut Map<String, Value>) -> HashMap<String, String> {
    let mut seq = val_u64(doc.get("seq"));
    let mut apps = doc
        .remove("apps")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();

    let mut removed: HashSet<usize> = HashSet::new();
    let mut rename_map: HashMap<String, String> = HashMap::new();

    for preset in APP_PRESETS {
        let mut keys: Vec<String> = Vec::with_capacity(1 + preset.aliases.len());
        keys.push(preset.name.to_ascii_lowercase());
        for &al in preset.aliases {
            keys.push(al.to_ascii_lowercase());
        }

        let mut matches: Vec<usize> = Vec::new();
        let mut target_idx: Option<usize> = None;
        for (i, a) in apps.iter().enumerate() {
            if removed.contains(&i) {
                continue;
            }
            let Some(name) = a.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let lc = name.to_ascii_lowercase();
            if keys.iter().any(|k| k == &lc) {
                matches.push(i);
                if name == preset.name {
                    target_idx = Some(i);
                }
            }
        }
        let target_idx = target_idx.or_else(|| matches.first().copied());
        let host_set: HashSet<String> = preset
            .hosts
            .iter()
            .map(|h| h.to_ascii_lowercase())
            .collect();

        if let Some(tidx) = target_idx {
            let mut excl_set: BTreeSet<String> = BTreeSet::new();
            let mut merged_sigs: Vec<Value> = Vec::new();
            for &mi in &matches {
                if let Some(obj) = apps[mi].as_object() {
                    excl_set.extend(excluded_to_set(obj.get("excluded")));
                    if let Some(mname) = obj.get("name").and_then(|v| v.as_str()) {
                        if mname != preset.name {
                            rename_map.insert(mname.to_string(), preset.name.to_string());
                        }
                    }
                    if let Some(arr) = obj.get("sigs").and_then(|v| v.as_array()) {
                        merged_sigs.extend(arr.iter().cloned());
                    }
                }
                if mi != tidx {
                    removed.insert(mi);
                }
            }

            if !excl_set.is_empty() {
                merged_sigs.retain(|sg| {
                    let Some(obj) = sg.as_object() else {
                        return false;
                    };
                    val_bool(obj.get("manual")) || !excl_set.contains(&sig_excl_key(obj))
                });
            }

            for sg in &mut merged_sigs {
                if let Some(obj) = sg.as_object_mut() {
                    let h = val_str(obj.get("host")).to_ascii_lowercase();
                    if !h.is_empty()
                        && host_set.contains(&h)
                        && val_str(obj.get("dport")).is_empty()
                        && val_str(obj.get("dict")).is_empty()
                        && val_str(obj.get("ip")).is_empty()
                    {
                        obj.insert("proto".to_string(), Value::String(String::new()));
                    }
                }
            }

            for &h in preset.hosts {
                let cand = make_sig_val("", "", h, "", false);
                if let Some(cobj) = cand.as_object() {
                    if !excl_set.contains(&sig_excl_key(cobj)) {
                        merged_sigs.push(cand);
                    }
                }
            }
            if preset.class == "game" {
                for &(proto, dport) in preset.ports {
                    let cand = make_sig_val(proto, dport, "", "", false);
                    if let Some(cobj) = cand.as_object() {
                        if !excl_set.contains(&sig_excl_key(cobj)) {
                            merged_sigs.push(cand);
                        }
                    }
                }
            }

            if let Some(target) = apps[tidx].as_object_mut() {
                target.insert("sigs".to_string(), Value::Array(dedup_sigs(merged_sigs)));
                target.insert("name".to_string(), Value::String(preset.name.to_string()));
                target.insert("class".to_string(), Value::String(preset.class.to_string()));
                target.insert("curated".to_string(), Value::Bool(true));
                target.insert("generic".to_string(), Value::Bool(false));
                target.remove("feed");
                set_excluded_field(target, &excl_set);
            }
        } else {
            let mut sigs: Vec<Value> = preset
                .hosts
                .iter()
                .map(|&h| make_sig_val("", "", h, "", false))
                .collect();
            if preset.class == "game" {
                for &(proto, dport) in preset.ports {
                    sigs.push(make_sig_val(proto, dport, "", "", false));
                }
            }
            seq += 1;
            apps.push(json!({
                "id": seq,
                "name": preset.name,
                "class": preset.class,
                "sigs": dedup_sigs(sigs),
                "curated": true,
                "generic": false,
            }));
        }
    }

    // Drop stale feed-owned greatfire-* meta-lists carrying no manual rules.
    for (i, a) in apps.iter().enumerate() {
        if removed.contains(&i) {
            continue;
        }
        let Some(obj) = a.as_object() else { continue };
        let is_curated = val_bool(obj.get("curated"));
        let name_lc = val_str(obj.get("name")).to_ascii_lowercase();
        if has_truthy_feed(obj.get("feed")) && !is_curated && name_lc.starts_with("greatfire") {
            let has_manual = obj
                .get("sigs")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().any(|s| val_bool(s.get("manual"))))
                .unwrap_or(false);
            if !has_manual {
                removed.insert(i);
            }
        }
    }

    let keep: Vec<Value> = apps
        .into_iter()
        .enumerate()
        .filter_map(|(i, a)| (!removed.contains(&i)).then_some(a))
        .collect();
    doc.insert("seq".to_string(), Value::from(seq));
    doc.insert("apps".to_string(), Value::Array(keep));
    doc.insert("preset_ver".to_string(), Value::from(PRESET_VER));
    normalize_apps_doc(doc);
    rename_map
}

// ---------- Feed URL Validation & Fetching ----------

enum FeedSource {
    Remote(String),
    Local(PathBuf),
}

fn validate_feed_url(
    uploads_dir: &Path,
    raw: &str,
    require_existing: bool,
) -> Result<FeedSource, String> {
    let url = raw.trim();
    if url.is_empty() || url.len() > 2048 {
        return Err("invalid url".to_string());
    }
    if url.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return Err("url contains whitespace or control characters".to_string());
    }
    let resolve_local = |fname: &str| -> Result<FeedSource, String> {
        let p = if require_existing {
            resolve_safe_existing_child_path(uploads_dir, fname)?
        } else {
            resolve_safe_child_path(uploads_dir, fname)?
        };
        Ok(FeedSource::Local(p))
    };
    if let Some(fname) = url.strip_prefix("upload://") {
        return resolve_local(fname);
    }
    if let Some(path_part) = url.strip_prefix("file://") {
        if path_part.contains("..") {
            return Err("invalid upload path".to_string());
        }
        if let Some(fname) = path_part.strip_prefix("/etc/zora/uploads/") {
            return resolve_local(fname);
        }
        let dyn_prefix = format!("{}/", uploads_dir.to_string_lossy().trim_end_matches('/'));
        if let Some(fname) = path_part.strip_prefix(&dyn_prefix) {
            return resolve_local(fname);
        }
        return Err("local feed must reside in uploads directory".to_string());
    }
    if url.starts_with("http://") || url.starts_with("https://") {
        let safe = validate_external_url(url)?;
        return Ok(FeedSource::Remote(safe));
    }
    Err("url must start with http://, https://, upload:// or file:///etc/zora/uploads/".to_string())
}

// ---------- AdBlock / Domain / GeoSite / URLPack Parsers ----------

#[derive(Debug, PartialEq, Eq)]
enum AdblockLine {
    Comment,
    Skip,
    Block(String),
    Allow(String),
}

fn strip_inline_comment(s: &str) -> &str {
    let mut out = s;
    for marker in [" #", "\t#", " //", "\t//"] {
        if let Some(pos) = out.find(marker) {
            out = &out[..pos];
        }
    }
    out.trim_end()
}

fn parse_adblock_line(line: &str) -> AdblockLine {
    let s = line.trim();
    if s.is_empty()
        || s.starts_with('!')
        || s.starts_with('#')
        || s.starts_with('[')
        || s.starts_with("//")
    {
        return AdblockLine::Comment;
    }

    // Strip inline hosts comments BEFORE cosmetic `##` detection so `0.0.0.0 a.com ## note` works.
    let h_cand = strip_inline_comment(s);
    let mut ws = h_cand.split_whitespace();
    if let (Some(addr_tok), Some(dom_tok), None) = (ws.next(), ws.next(), ws.next()) {
        if (addr_tok.contains('.') || addr_tok.contains(':'))
            && addr_tok
                .bytes()
                .all(|b| matches!(b, b'0' | b'1' | b'2' | b'7' | b':' | b'.'))
        {
            let dom = dom_tok.to_ascii_lowercase();
            let dom = dom.trim_end_matches('.');
            return if is_domain_token(dom) {
                AdblockLine::Block(dom.to_string())
            } else {
                AdblockLine::Skip
            };
        }
    }

    if s.contains("##")
        || s.contains("#@#")
        || s.contains("#?#")
        || s.contains("#$#")
        || s.starts_with('/')
    {
        return AdblockLine::Skip;
    }

    let (is_allow, rest) = match s.strip_prefix("@@") {
        Some(r) => (true, r),
        None => (false, s),
    };

    if let Some(mut body) = rest.strip_prefix("||") {
        if let Some(dollar) = body.find('$') {
            let mods = body[dollar + 1..].to_ascii_lowercase();
            if !matches!(mods.as_str(), "" | "important" | "all" | "document") {
                return AdblockLine::Skip;
            }
            body = &body[..dollar];
        }
        if let Some(caret) = body.find('^') {
            body = &body[..caret];
        }
        let body = body
            .to_ascii_lowercase();
        let body = body
            .trim_start_matches('*')
            .trim_start_matches('.')
            .trim_end_matches('.');
        if body.contains(['/', '*', '?']) {
            return AdblockLine::Skip;
        }
        if is_domain_token(body) {
            return if is_allow {
                AdblockLine::Allow(body.to_string())
            } else {
                AdblockLine::Block(body.to_string())
            };
        }
        return AdblockLine::Skip;
    }

    if is_allow {
        return AdblockLine::Skip;
    }

    let dtok = h_cand.to_ascii_lowercase();
    let dtok = dtok
        .trim_start_matches('*')
        .trim_start_matches('.')
        .trim_end_matches('.');
    if is_domain_token(dtok) {
        AdblockLine::Block(dtok.to_string())
    } else {
        AdblockLine::Skip
    }
}

fn parse_app_domain_list(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for line in raw.lines() {
        let stripped = line.split('#').next().unwrap_or("").trim().to_ascii_lowercase();
        if stripped.is_empty()
            || stripped.starts_with("include:")
            || stripped.starts_with("regexp:")
        {
            continue;
        }
        let stripped = stripped
            .strip_prefix("full:")
            .or_else(|| stripped.strip_prefix("domain:"))
            .unwrap_or(&stripped);
        let dom = stripped.split_whitespace().next().unwrap_or("").trim();
        let dom = dom.split('@').next().unwrap_or("").trim();
        if is_domain_token(dom) && seen.insert(dom.to_string()) {
            out.push(dom.to_string());
        }
    }
    out
}

fn pb_varint(data: &[u8], mut i: usize) -> Option<(u64, usize)> {
    let mut v: u64 = 0;
    let mut shift: u32 = 0;
    while i < data.len() {
        let b = data[i];
        i += 1;
        v |= ((b & 0x7f) as u64) << shift;
        if b < 0x80 {
            return Some((v, i));
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
    None
}

enum PbVal<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
    Skip,
}

fn pb_field(data: &[u8], i: usize) -> Option<(u64, PbVal<'_>, usize)> {
    let (key, mut pos) = pb_varint(data, i)?;
    let wire = key & 7;
    let tag = key >> 3;
    match wire {
        0 => {
            let (v, nxt) = pb_varint(data, pos)?;
            Some((tag, PbVal::Varint(v), nxt))
        }
        2 => {
            let (len, nxt) = pb_varint(data, pos)?;
            pos = nxt;
            let len_usize = usize::try_from(len).ok()?;
            let end = pos.checked_add(len_usize)?;
            if end > data.len() {
                return None;
            }
            Some((tag, PbVal::Bytes(&data[pos..end]), end))
        }
        5 => {
            let end = pos.checked_add(4)?;
            (end <= data.len()).then_some((tag, PbVal::Skip, end))
        }
        1 => {
            let end = pos.checked_add(8)?;
            (end <= data.len()).then_some((tag, PbVal::Skip, end))
        }
        _ => None,
    }
}

fn parse_geosite_categories(data: &[u8]) -> BTreeMap<String, Vec<String>> {
    let mut out: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut i = 0;
    while i < data.len() {
        let Some((tag, val, nxt)) = pb_field(data, i) else {
            break;
        };
        i = nxt;
        if tag == 1 {
            if let PbVal::Bytes(entry) = val {
                let mut code: Option<String> = None;
                let mut domains: Vec<String> = Vec::new();
                let mut j = 0;
                while j < entry.len() {
                    let Some((t2, v2, n2)) = pb_field(entry, j) else {
                        break;
                    };
                    j = n2;
                    if t2 == 1 {
                        if let PbVal::Bytes(b) = v2 {
                            if let Ok(s) = std::str::from_utf8(b) {
                                code = Some(s.to_string());
                            }
                        }
                    } else if t2 == 2 {
                        if let PbVal::Bytes(dom_msg) = v2 {
                            let mut dtype: u64 = 0;
                            let mut dval: Option<&str> = None;
                            let mut k = 0;
                            while k < dom_msg.len() {
                                let Some((t3, v3, n3)) = pb_field(dom_msg, k) else {
                                    break;
                                };
                                k = n3;
                                match (t3, v3) {
                                    (1, PbVal::Varint(t)) => dtype = t,
                                    (2, PbVal::Bytes(b)) => {
                                        if let Ok(s) = std::str::from_utf8(b) {
                                            dval = Some(s);
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            if let Some(dv_raw) = dval {
                                if dtype == 2 || dtype == 3 {
                                    let dv = dv_raw
                                        .to_ascii_lowercase()
                                        .trim_matches('.')
                                        .to_string();
                                    if dv.contains('.') {
                                        domains.push(dv);
                                    }
                                }
                            }
                        }
                    }
                }
                if let Some(c) = code {
                    if !domains.is_empty() {
                        out.insert(c, domains);
                    }
                }
            }
        }
    }
    out
}

fn is_routing_geosite(lc: &str) -> bool {
    lc.starts_with("geolocation")
        || lc.starts_with("category")
        || lc.starts_with("tld")
        || lc.ends_with("-tld")
        || lc.starts_with("greatfire")
        || matches!(
            lc,
            "cn" | "china-list"
                | "direct"
                | "proxy"
                | "private"
                | "gfw"
                | "google-registry-tld"
                | "connectivity-check"
                | "win-spy"
        )
}

fn map_urlpack_class(cat_name: &str) -> &'static str {
    let s = trim_lc(cat_name);
    if s.is_empty() {
        return "other";
    }
    if let Some(&exact) = URLPACK_VALID_CLASSES.iter().find(|&&c| c == s) {
        return exact;
    }
    if s.contains("人工智能")
        || s.contains("大模型")
        || s.contains("aigc")
        || s.contains("智能助手")
        || s.contains("llm")
        || s == "ai"
        || s.starts_with("ai ")
        || s.starts_with("ai-")
        || s.starts_with("ai_")
        || s.starts_with("ai/")
        || s.ends_with(" ai")
        || s.ends_with("-ai")
        || s.ends_with("_ai")
        || s.ends_with("/ai")
    {
        return "ai";
    }
    if ["游戏", "电竞", "game", "gaming", "esport"]
        .iter()
        .any(|k| s.contains(k))
    {
        return "game";
    }
    if [
        "视频", "直播", "影视", "影音", "动漫", "短剧", "video", "stream", "live", "anime",
        "movie", "media",
    ]
    .iter()
    .any(|k| s.contains(k))
    {
        return "video";
    }
    if [
        "音乐", "音频", "播客", "电台", "听书", "小说", "阅读", "music", "audio", "podcast", "book",
    ]
    .iter()
    .any(|k| s.contains(k))
    {
        return "music";
    }
    if s == "im"
        || [
            "社交", "通讯", "聊天", "社区", "论坛", "资讯", "新闻", "博客", "social", "chat",
            "forum", "community", "messenger", "news",
        ]
        .iter()
        .any(|k| s.contains(k))
    {
        return "social";
    }
    if [
        "购物", "电商", "生活", "外卖", "出行", "地图", "旅游", "支付", "金融", "银行", "快递",
        "物流", "房产", "汽车", "shop", "commerce", "pay", "finance", "bank", "travel", "map",
        "food", "life",
    ]
    .iter()
    .any(|k| s.contains(k))
    {
        return "shopping";
    }
    if [
        "办公", "效率", "协作", "会议", "文档", "邮箱", "邮件", "企业", "教育", "学习", "work",
        "office", "collab", "meeting", "mail", "edu", "productivity",
    ]
    .iter()
    .any(|k| s.contains(k))
    {
        return "work";
    }
    if [
        "云", "网盘", "下载", "存储", "cdn", "nas", "物联网", "智能家居", "cloud", "storage",
        "drive", "disk", "download", "iot",
    ]
    .iter()
    .any(|k| s.contains(k))
    {
        return "cloud";
    }
    if [
        "开发", "编程", "代码", "工具", "系统", "安全", "网络", "科技", "技术", "dev", "code",
        "git", "tech", "system", "tool", "security",
    ]
    .iter()
    .any(|k| s.contains(k))
    {
        return "dev";
    }
    "other"
}

struct UrlpackApp {
    class: String,
    domains: Vec<String>,
}

fn parse_urlpack_json(val: &Value) -> BTreeMap<String, UrlpackApp> {
    let mut apps: BTreeMap<String, UrlpackApp> = BTreeMap::new();
    let mut push_entry = |name: &str, cls: &str, doms: &[Value]| {
        let cname = name.trim();
        if cname.is_empty() {
            return;
        }
        let mut seen = HashSet::new();
        let mut clean = Vec::new();
        for d in doms {
            if let Some(raw) = d.as_str() {
                let dom = raw
                    .trim()
                    .to_ascii_lowercase()
                    .trim_start_matches('*')
                    .trim_start_matches('.')
                    .trim_end_matches('.')
                    .to_string();
                if is_domain_token(&dom) && seen.insert(dom.clone()) {
                    clean.push(dom);
                }
            }
        }
        if !clean.is_empty() {
            apps.insert(
                cname.to_string(),
                UrlpackApp {
                    class: map_urlpack_class(cls).to_string(),
                    domains: clean,
                },
            );
        }
    };

    if let Some(arr) = val.get("apps").and_then(|v| v.as_array()).or_else(|| val.as_array()) {
        for item in arr {
            let name = val_str(item.get("name"));
            let cls = val_str(item.get("class"));
            if let Some(doms) = item
                .get("domains")
                .or_else(|| item.get("hosts"))
                .and_then(|v| v.as_array())
            {
                push_entry(&name, &cls, doms);
            }
        }
        return apps;
    }
    if let Some(obj) = val.as_object() {
        for (name, v) in obj {
            if let Some(doms) = v.as_array() {
                push_entry(name, "other", doms);
            } else if let Some(inner) = v.as_object() {
                let cls = val_str(inner.get("class"));
                if let Some(doms) = inner
                    .get("domains")
                    .or_else(|| inner.get("hosts"))
                    .and_then(|x| x.as_array())
                {
                    push_entry(name, &cls, doms);
                }
            }
        }
    }
    apps
}

fn parse_urlpack(raw: &str) -> BTreeMap<String, UrlpackApp> {
    let trimmed = raw.trim_start();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
            let parsed = parse_urlpack_json(&v);
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }

    let mut sec = String::new();
    let mut cats: HashMap<String, &'static str> = HashMap::new();
    let mut apps: BTreeMap<String, UrlpackApp> = BTreeMap::new();
    let mut seen_dom: HashMap<String, HashSet<String>> = HashMap::new();

    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if let Some(hdr) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            sec = trim_lc(hdr);
            continue;
        }
        if sec == "cats" {
            let mut cols = line.split('\t');
            let cid = cols.next().unwrap_or("").trim();
            let cname = cols.next().unwrap_or("").trim();
            if !cid.is_empty() && !cname.is_empty() {
                cats.insert(cid.to_string(), map_urlpack_class(cname));
            }
        } else if sec == "urls" {
            let mut cols = line.split('\t');
            let dom_raw = cols.next().unwrap_or("").trim().to_ascii_lowercase();
            let dom = dom_raw
                .trim_start_matches('*')
                .trim_start_matches('.')
                .trim_end_matches('.')
                .to_string();
            let app = cols.next().unwrap_or("").trim();
            let cid = cols.next().unwrap_or("").trim();
            if app.is_empty() || !is_domain_token(&dom) {
                continue;
            }
            let cls = if !cid.is_empty() {
                cats.get(cid)
                    .copied()
                    .unwrap_or_else(|| map_urlpack_class(cid))
            } else {
                "other"
            };
            let ent = apps.entry(app.to_string()).or_insert_with(|| UrlpackApp {
                class: cls.to_string(),
                domains: Vec::new(),
            });
            if ent.class == "other" && cls != "other" {
                ent.class = cls.to_string();
            }
            let set = seen_dom.entry(app.to_string()).or_default();
            if set.insert(dom.clone()) {
                ent.domains.push(dom);
            }
        }
    }
    apps
}

fn append_manual_sigs_to_app(dst: &mut Map<String, Value>, src_sigs: &[Value]) {
    let mut dst_sigs = dst
        .remove("sigs")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for (i, s) in dst_sigs.iter().enumerate() {
        if let Some(obj) = s.as_object() {
            seen.insert(sig_key_lc(obj), i);
        }
    }
    for s in src_sigs {
        let Some(obj) = s.as_object() else { continue };
        let is_man = val_bool(obj.get("manual"));
        let has_ip = !val_str(obj.get("ip")).is_empty();
        if !is_man && !has_ip {
            continue;
        }
        let k = sig_key_lc(obj);
        if let Some(&pos) = seen.get(&k) {
            if is_man {
                if let Some(pobj) = dst_sigs[pos].as_object_mut() {
                    pobj.insert("manual".to_string(), Value::Bool(true));
                }
            }
        } else {
            seen.insert(k, dst_sigs.len());
            dst_sigs.push(s.clone());
        }
    }
    dst.insert("sigs".to_string(), Value::Array(dst_sigs));
}

fn build_preset_alias_index(apps: &[Value]) -> HashMap<String, usize> {
    let mut by_name: HashMap<String, usize> = HashMap::new();
    for (i, a) in apps.iter().enumerate() {
        if let Some(n) = a.get("name").and_then(|v| v.as_str()) {
            by_name.insert(n.to_ascii_lowercase(), i);
        }
    }
    let mut alias_to_idx: HashMap<String, usize> = HashMap::new();
    for p in APP_PRESETS {
        if let Some(&idx) = by_name.get(&p.name.to_ascii_lowercase()) {
            alias_to_idx.insert(p.name.to_ascii_lowercase(), idx);
            for &al in p.aliases {
                alias_to_idx.insert(al.to_ascii_lowercase(), idx);
            }
        }
    }
    alias_to_idx
}

fn merge_multi_app_feed(
    doc: &mut Map<String, Value>,
    fid: &str,
    default_cls: &str,
    entries: Vec<(String, String, Vec<String>, bool)>, // (name, cls, domains, skip_routing_check)
    is_geosite: bool,
) -> (usize, usize, usize) {
    let mut seq = val_u64(doc.get("seq"));
    let mut apps = doc
        .remove("apps")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();

    let mut by_name: HashMap<String, usize> = HashMap::new();
    for (i, a) in apps.iter().enumerate() {
        if let Some(n) = a.get("name").and_then(|v| v.as_str()) {
            by_name.insert(n.to_ascii_lowercase(), i);
        }
    }
    let alias_to_idx = build_preset_alias_index(&apps);

    let mut made = 0usize;
    let mut updated = 0usize;
    let mut skipped = 0usize;
    let mut seen_idx: HashSet<usize> = HashSet::new();

    for (app_name, entry_cls, domains, filter_valid_dom) in entries {
        let lc = app_name.to_ascii_lowercase();
        if is_geosite && is_routing_geosite(&lc) {
            skipped += 1;
            continue;
        }
        let generic = if is_geosite {
            (app_name == app_name.to_ascii_uppercase() && domains.len() > 50)
                || domains.len() > 300
        } else {
            domains.len() > 300
        };
        let cls = if !entry_cls.is_empty() && entry_cls != "other" {
            entry_cls.as_str()
        } else if !default_cls.is_empty() {
            default_cls
        } else {
            "other"
        };

        let existing = alias_to_idx.get(&lc).or_else(|| by_name.get(&lc)).copied();
        if let Some(idx) = existing {
            let is_protected = apps[idx]
                .as_object()
                .map(|o| val_bool(o.get("curated")) || !has_truthy_feed(o.get("feed")))
                .unwrap_or(true);
            if is_protected {
                skipped += 1;
                continue;
            }
            if let Some(ex) = apps[idx].as_object_mut() {
                let excl_set = excluded_to_set(ex.get("excluded"));
                let mut sigs: Vec<Value> = Vec::new();
                let mut seen_sig: HashMap<String, usize> = HashMap::new();
                for dom in &domains {
                    let dv = dom.to_ascii_lowercase();
                    let dv = dv.trim_matches('.');
                    let ok_dom = if filter_valid_dom {
                        is_domain_token(dv)
                    } else {
                        dv.contains('.')
                    };
                    let k = format!("{dv}|tcp|||");
                    if ok_dom
                        && !excl_set.contains(&k)
                        && !excl_set.contains(dv)
                        && !seen_sig.contains_key(&k)
                    {
                        seen_sig.insert(k, sigs.len());
                        sigs.push(make_sig_val("tcp", "", dv, "", false));
                    }
                }
                // Preserve user manual or IP-bearing signatures across daily feed refreshes.
                if let Some(old_sigs) = ex.get("sigs").and_then(|v| v.as_array()) {
                    for s in old_sigs {
                        let Some(sobj) = s.as_object() else { continue };
                        let is_man = val_bool(sobj.get("manual"));
                        let has_ip = !val_str(sobj.get("ip")).is_empty();
                        if !is_man && !has_ip {
                            continue;
                        }
                        let k = sig_key_lc(sobj);
                        if let Some(&pos) = seen_sig.get(&k) {
                            if is_man {
                                if let Some(pobj) = sigs[pos].as_object_mut() {
                                    pobj.insert("manual".to_string(), Value::Bool(true));
                                }
                            }
                        } else {
                            seen_sig.insert(k, sigs.len());
                            sigs.push(s.clone());
                        }
                    }
                }
                if !sigs.is_empty() || !excl_set.is_empty() {
                    ex.insert("sigs".to_string(), Value::Array(sigs));
                    ex.insert("feed".to_string(), Value::String(fid.to_string()));
                    ex.insert("generic".to_string(), Value::Bool(generic));
                    if !is_geosite && cls != "other" {
                        ex.insert("class".to_string(), Value::String(cls.to_string()));
                    }
                    seen_idx.insert(idx);
                    updated += 1;
                } else {
                    skipped += 1;
                }
            }
        } else {
            let mut sigs: Vec<Value> = Vec::new();
            let mut seen_sig: HashSet<String> = HashSet::new();
            for dom in &domains {
                let dv = dom.to_ascii_lowercase();
                let dv = dv.trim_matches('.');
                let ok_dom = if filter_valid_dom {
                    is_domain_token(dv)
                } else {
                    dv.contains('.')
                };
                let k = format!("{dv}|tcp|||");
                if ok_dom && seen_sig.insert(k) {
                    sigs.push(make_sig_val("tcp", "", dv, "", false));
                }
            }
            if !sigs.is_empty() {
                seq += 1;
                let idx = apps.len();
                apps.push(json!({
                    "id": seq,
                    "name": app_name,
                    "class": cls,
                    "sigs": sigs,
                    "feed": fid,
                    "generic": generic,
                }));
                by_name.insert(lc, idx);
                seen_idx.insert(idx);
                made += 1;
            } else {
                skipped += 1;
            }
        }
    }

    // Prune stale apps owned by this feed (preserving manual signatures).
    let mut manual_transfers: Vec<(usize, Vec<Value>)> = Vec::new();
    let mut keep_flags = vec![true; apps.len()];
    for (i, a) in apps.iter_mut().enumerate() {
        let Some(obj) = a.as_object_mut() else {
            continue;
        };
        let owned = feed_id_str(obj.get("feed")) == fid && !val_bool(obj.get("curated"));
        if !owned {
            continue;
        }
        let lc_name = val_str(obj.get("name")).to_ascii_lowercase();
        let aliased = alias_to_idx.get(&lc_name).copied().filter(|&t| t != i);
        let should_prune = !seen_idx.contains(&i)
            || (is_geosite && is_routing_geosite(&lc_name))
            || aliased.is_some();
        if !should_prune {
            continue;
        }
        if let Some(target_idx) = aliased {
            let src_sigs = obj
                .get("sigs")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            manual_transfers.push((target_idx, src_sigs));
            keep_flags[i] = false;
        } else {
            let man_sigs: Vec<Value> = obj
                .get("sigs")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter(|s| {
                            s.as_object()
                                .map(|o| val_bool(o.get("manual")) || !val_str(o.get("ip")).is_empty())
                                .unwrap_or(false)
                        })
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            if !man_sigs.is_empty() {
                obj.insert("sigs".to_string(), Value::Array(man_sigs));
                obj.remove("feed");
            } else {
                keep_flags[i] = false;
            }
        }
    }
    for (target_idx, src_sigs) in manual_transfers {
        if let Some(dst) = apps.get_mut(target_idx).and_then(|v| v.as_object_mut()) {
            append_manual_sigs_to_app(dst, &src_sigs);
        }
    }
    let keep: Vec<Value> = apps
        .into_iter()
        .enumerate()
        .filter_map(|(i, a)| keep_flags[i].then_some(a))
        .collect();
    doc.insert("seq".to_string(), Value::from(seq));
    doc.insert("apps".to_string(), Value::Array(keep));
    normalize_apps_doc(doc);
    (made, updated, skipped)
}

// ---------- Domain Rendering & Sidecar Metadata ----------

fn domain_entry_feed(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Object(m) => feed_id_str(m.get("feed")),
        _ => String::new(),
    }
}

fn is_domain_doc_active(d: &Map<String, Value>, now: u64) -> bool {
    let enabled = d.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
    if !enabled {
        return false;
    }
    let pu = val_u64(d.get("paused_until"));
    !(pu > 0 && now < pu)
}

fn compute_skipped_parents(
    names: &Map<String, Value>,
    allow: &Map<String, Value>,
    upstream: &str,
) -> HashSet<String> {
    let mut skipped = HashSet::new();
    if !upstream.is_empty() || allow.is_empty() {
        return skipped;
    }
    let mut ancestors: HashSet<String> = HashSet::new();
    for al in allow.keys() {
        let mut cur = al.as_str();
        while let Some(dot) = cur.find('.') {
            cur = &cur[dot + 1..];
            if !cur.is_empty() {
                ancestors.insert(cur.to_string());
            }
        }
    }
    for parent in ancestors {
        if names.contains_key(&parent) && match_suffix(allow, &parent).is_none() {
            skipped.insert(parent);
        }
    }
    skipped
}

// ---------- ZoraDispatcher Internal Persistence Helpers ----------

impl ZoraDispatcher {
    fn feeds_detect_dnsmasq_upstream(&self) -> String {
        if let Some(raw) = read_uci_option(&self.cfg.uci_dir.join("dhcp"), "@dnsmasq[0]", "server")
        {
            for tok in raw.split_whitespace() {
                if !tok.is_empty() && !tok.contains('/') {
                    return tok.to_string();
                }
            }
        }
        for rf in [
            "/tmp/resolv.conf.d/resolv.conf.auto",
            "/tmp/resolv.conf.auto",
        ] {
            if let Some(content) = read_string_bounded(Path::new(rf), 32 * 1024) {
                for line in content.lines() {
                    let mut parts = line.split_whitespace();
                    if parts.next() == Some("nameserver") {
                        if let Some(ns) = parts.next() {
                            if !ns.is_empty() {
                                return ns.to_string();
                            }
                        }
                    }
                }
            }
        }
        String::new()
    }

    fn save_domains_and_render(&self, doc: &Map<String, Value>, now: u64) -> Result<(), String> {
        let dom_path = self.state_path("domains.json");
        write_json_atomic(&dom_path, &Value::Object(doc.clone()), 0o644)?;
        self.invalidate_path(&dom_path);
        self.render_domain_files_from_doc(doc, now)
    }

    fn render_domain_files_from_doc(
        &self,
        doc: &Map<String, Value>,
        now: u64,
    ) -> Result<(), String> {
        let feat = self.load_features();
        let adblock_on = self.feature_enabled(&feat, "adblock");
        let active = adblock_on && is_domain_doc_active(doc, now);

        let empty = Map::new();
        let names = doc
            .get("names")
            .and_then(|v| v.as_object())
            .unwrap_or(&empty);
        let allow = doc
            .get("allow")
            .and_then(|v| v.as_object())
            .unwrap_or(&empty);
        let upstream = self.feeds_detect_dnsmasq_upstream();
        let skipped_no_ups = compute_skipped_parents(names, allow, "");
        let empty_skipped: HashSet<String> = HashSet::new();
        let skipped_map = if upstream.is_empty() {
            &skipped_no_ups
        } else {
            // When upstream is configured, allowlisted subdomains get explicit upstream forwarding
            // in domainblock.servers, so parent rules need not be skipped.
            &empty_skipped
        };

        let mut sorted_names: Vec<&str> = names.keys().map(String::as_str).collect();
        sorted_names.sort_unstable();
        let mut sorted_allow: Vec<&str> = allow.keys().map(String::as_str).collect();
        sorted_allow.sort_unstable();

        let mut servers_buf = String::new();
        let mut skipped_parent_rendered = 0u64;

        if !active {
            servers_buf.push_str("# generated by zora - disabled or paused\n");
        } else {
            servers_buf.push_str("# generated by zora - edits are lost on the next refresh\n");
            for name in &sorted_names {
                if match_suffix(allow, name).is_some() {
                    continue;
                }
                if skipped_map.contains(*name) {
                    skipped_parent_rendered += 1;
                    continue;
                }
                servers_buf.push_str("server=/");
                servers_buf.push_str(name);
                servers_buf.push_str("/\n");
            }
            if !upstream.is_empty() {
                for al in &sorted_allow {
                    if match_suffix(names, al).is_some() {
                        servers_buf.push_str("server=/");
                        servers_buf.push_str(al);
                        servers_buf.push('/');
                        servers_buf.push_str(&upstream);
                        servers_buf.push('\n');
                    }
                }
            }
        }

        // Single-file Option A: domainblock.servers only (cuts dnsmasq RSS & file size).
        let servers_path = self.state_path("domainblock.servers");
        write_text_atomic(&servers_path, &servers_buf, 0o644)?;
        self.invalidate_path(&servers_path);

        // Remove stale legacy domainblock.hosts and /tmp/hosts mirror if present.
        let hosts_path = self.state_path("domainblock.hosts");
        if fs::remove_file(&hosts_path).is_ok() {
            self.invalidate_path(&hosts_path);
        }
        let live_hosts = self.tmp_path("hosts").join("zora-domainblock.hosts");
        if fs::remove_file(&live_hosts).is_ok() {
            self.invalidate_path(&live_hosts);
        }

        // Write compact sidecar `domains.meta.json` (`0644`).
        let mut manual_cnt = 0u64;
        let mut feed_cnt = 0u64;
        let mut feed_counts: Map<String, Value> = Map::new();
        for raw in names.values() {
            match raw {
                Value::String(fid) => {
                    feed_cnt += 1;
                    if !fid.is_empty() {
                        let c = val_u64(feed_counts.get(fid)) + 1;
                        feed_counts.insert(fid.clone(), Value::from(c));
                    }
                }
                Value::Number(n) => {
                    feed_cnt += 1;
                    let fid = n.to_string();
                    let c = val_u64(feed_counts.get(&fid)) + 1;
                    feed_counts.insert(fid, Value::from(c));
                }
                Value::Object(m) => {
                    if m.get("source").and_then(|v| v.as_str()) == Some("feed") {
                        feed_cnt += 1;
                    } else {
                        manual_cnt += 1;
                    }
                    let fid = feed_id_str(m.get("feed"));
                    if !fid.is_empty() {
                        let c = val_u64(feed_counts.get(&fid)) + 1;
                        feed_counts.insert(fid, Value::from(c));
                    }
                }
                _ => manual_cnt += 1,
            }
        }

        let dom_path = self.state_path("domains.json");
        let (src_mtime, src_size, src_ino) = fs::metadata(&dom_path)
            .map(|m| (m.mtime().max(0) as u64, m.size(), m.ino()))
            .unwrap_or((0, 0, 0));
        let meta = json!({
            "enabled": doc.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
            "paused_until": val_u64(doc.get("paused_until")),
            "count": names.len(),
            "manual_count": manual_cnt,
            "feed_count": feed_cnt,
            "allow_count": allow.len(),
            "feed_counts": Value::Object(feed_counts),
            "skipped_parent": if active { skipped_parent_rendered } else { 0 },
            "skipped_parent_no_ups": skipped_no_ups.len(),
            "src_mtime": src_mtime,
            "src_size": src_size,
            "src_ino": src_ino,
            "src_file": dom_path.to_string_lossy(),
            "updated": now,
        });
        let meta_path = self.state_path("domains.meta.json");
        write_json_atomic(&meta_path, &meta, 0o644)?;
        self.invalidate_path(&meta_path);
        Ok(())
    }

    async fn feeds_sighup_dnsmasq(&self) -> bool {
        let _ = fs::remove_file(self.tmp_path("zora-dnshits-cache.json"));
        if !self.cfg.run_nft_selfcheck {
            return true;
        }
        // NEVER run `dnsmasq restart`: SIGHUP reloads servers-file without dropping LAN DNS.
        match run_cmd_bounded("killall", &["-HUP", "dnsmasq"], 5).await {
            Ok((code, _, _)) => code == 0,
            Err(_) => false,
        }
    }

    fn render_rules_file(&self) -> Result<(usize, usize, usize, usize, usize), String> {
        let blocked = read_json_object_fresh(&self.state_path("blocked.json"));
        let ips = read_json_object_fresh(&self.state_path("blocked_ips.json"));
        let ports_doc = read_json_object_fresh(&self.state_path("ports.json"));

        let mut smacs: Vec<&str> = blocked.keys().map(String::as_str).collect();
        smacs.sort_unstable();

        let lan_info = self.read_lan_info();
        let lan_dev = if lan_info
            .primary_dev
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
            && !lan_info.primary_dev.is_empty()
        {
            lan_info.primary_dev
        } else {
            "br-lan".to_string()
        };
        let oif_expr = format!("\"{lan_dev}\"");

        let mut lines: Vec<String> = vec![
            "# Generated by zora.core - do not edit by hand".to_string(),
            format!(
                "# Revert: rm {} && nft delete table inet zora_block",
                self.cfg.rule_file.display()
            ),
            String::new(),
            "table inet zora_block".to_string(),
            "delete table inet zora_block".to_string(),
            String::new(),
            "table inet zora_block {".to_string(),
            String::new(),
            "chain user_pre_input {".to_string(),
            "\ttype filter hook input priority -1; policy accept;".to_string(),
        ];

        for mac in &smacs {
            let st = blocked.get(*mac).and_then(|v| v.as_object());
            let pol = st.and_then(|s| s.get("policy")).and_then(|v| v.as_object());
            let src = st
                .and_then(|s| s.get("source"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let default_scope = if src == "curfew" || src == "schedule" {
                "wan_only"
            } else {
                "full_isolate"
            };
            let scope = pol
                .and_then(|p| p.get("scope"))
                .and_then(|v| v.as_str())
                .unwrap_or(default_scope);
            let verdict = if pol.and_then(|p| p.get("action")).and_then(|v| v.as_str())
                == Some("reject")
            {
                "reject with icmpx type admin-prohibited"
            } else {
                "drop"
            };
            if scope == "wan_only" {
                let allow_dns = pol
                    .and_then(|p| p.get("allow_dns"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if !allow_dns {
                    lines.push(format!(
                        "\tether saddr {mac} fib daddr type {{ local, broadcast, multicast }} meta l4proto {{ tcp, udp }} th dport 53 counter {verdict} comment \"zora:{mac}\""
                    ));
                }
                lines.push(format!(
                    "\tether saddr {mac} fib daddr type unicast counter {verdict} comment \"zora:{mac}\""
                ));
            } else {
                lines.push(format!(
                    "\tether saddr {mac} counter {verdict} comment \"zora:{mac}\""
                ));
            }
        }
        lines.push("}".to_string());

        if let Some(rules) = ports_doc.get("rules").and_then(|v| v.as_array()) {
            let active_ports: Vec<&Map<String, Value>> = rules
                .iter()
                .filter_map(|r| r.as_object())
                .filter(|r| r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true))
                .collect();
            if !active_ports.is_empty() {
                lines.push(String::new());
                lines.push("chain user_port_forward {".to_string());
                lines.push("\ttype filter hook forward priority -1; policy accept;".to_string());
                for r in active_ports {
                    let mac = val_str(r.get("mac"));
                    let proto = val_str(r.get("proto"));
                    let port = val_u64(r.get("port"));
                    let rid = val_u64(r.get("id"));
                    if !mac.is_empty() && (proto == "tcp" || proto == "udp") && (1..=65535).contains(&port) {
                        lines.push(format!(
                            "\tether saddr {mac} {proto} dport {port} counter drop comment \"zora-port:{rid}\""
                        ));
                    }
                }
                lines.push("}".to_string());
            }
        }

        lines.push(String::new());
        lines.push("chain user_pre_forward {".to_string());
        lines.push("\ttype filter hook forward priority -1; policy accept;".to_string());
        for mac in &smacs {
            let st = blocked.get(*mac).and_then(|v| v.as_object());
            let pol = st.and_then(|s| s.get("policy")).and_then(|v| v.as_object());
            let src = st
                .and_then(|s| s.get("source"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let default_scope = if src == "curfew" || src == "schedule" {
                "wan_only"
            } else {
                "full_isolate"
            };
            let scope = pol
                .and_then(|p| p.get("scope"))
                .and_then(|v| v.as_str())
                .unwrap_or(default_scope);
            let allow_lan_fwd = pol
                .and_then(|p| p.get("allow_lan_fwd"))
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let verdict = if pol.and_then(|p| p.get("action")).and_then(|v| v.as_str())
                == Some("reject")
            {
                "reject with icmpx type admin-prohibited"
            } else {
                "drop"
            };
            if scope != "full_isolate" && allow_lan_fwd {
                lines.push(format!(
                    "\tether saddr {mac} oifname != {oif_expr} counter {verdict} comment \"zora:{mac}\""
                ));
            } else {
                lines.push(format!(
                    "\tether saddr {mac} counter {verdict} comment \"zora:{mac}\""
                ));
            }
        }
        lines.push("}".to_string());

        let mut v4_ranges: Vec<(u32, u32)> = Vec::new();
        let mut v6_ranges: Vec<(u128, u128)> = Vec::new();
        for ip in ips.keys() {
            if let Some(norm) = normalize_ip(ip) {
                if norm.contains(':') {
                    if let Some(r) = parse_v6_cidr_range(&norm) {
                        v6_ranges.push(r);
                    }
                } else if let Some(r) = parse_v4_cidr_range(&norm) {
                    v4_ranges.push(r);
                }
            }
        }
        let raw_v4 = v4_ranges.len();
        let raw_v6 = v6_ranges.len();
        let v4 = coalesce_v4_ranges(v4_ranges);
        let v6 = coalesce_v6_ranges(v6_ranges);

        if !v4.is_empty() || !v6.is_empty() {
            lines.push(String::new());
            if !v4.is_empty() {
                lines.push(format!(
                    "set blocked_ip4 {{\n\ttype ipv4_addr\n\tflags interval\n\tcounter\n\telements = {{ {} }}\n}}\n",
                    v4.join(", ")
                ));
            }
            if !v6.is_empty() {
                lines.push(format!(
                    "set blocked_ip6 {{\n\ttype ipv6_addr\n\tflags interval\n\tcounter\n\telements = {{ {} }}\n}}\n",
                    v6.join(", ")
                ));
            }
            lines.push(
                "chain user_ip_input {\n\ttype filter hook input priority -1; policy accept;"
                    .to_string(),
            );
            if !v4.is_empty() {
                lines.push(
                    "\tip saddr @blocked_ip4 counter drop comment \"zora-ip-in\"".to_string(),
                );
            }
            if !v6.is_empty() {
                lines.push(
                    "\tip6 saddr @blocked_ip6 counter drop comment \"zora-ip6-in\"".to_string(),
                );
            }
            lines.push(
                "}\n\nchain user_ip_forward {\n\ttype filter hook forward priority -1; policy accept;"
                    .to_string(),
            );
            if !v4.is_empty() {
                lines.push(
                    "\tip daddr @blocked_ip4 counter drop comment \"zora-ip-out\"\n\tip saddr @blocked_ip4 counter drop comment \"zora-ip-in\""
                        .to_string(),
                );
            }
            if !v6.is_empty() {
                lines.push(
                    "\tip6 daddr @blocked_ip6 counter drop comment \"zora-ip6-out\"\n\tip6 saddr @blocked_ip6 counter drop comment \"zora-ip6-in\""
                        .to_string(),
                );
            }
            lines.push("}".to_string());
        }
        lines.push("}".to_string());
        lines.push(String::new());

        write_text_atomic(&self.cfg.rule_file, &lines.join("\n"), 0o644)?;
        self.invalidate_path(&self.cfg.rule_file);
        Ok((smacs.len(), raw_v4, v4.len(), raw_v6, v6.len()))
    }

    async fn reconcile_nft_table_safe(&self) -> Result<bool, String> {
        if !self.cfg.run_nft_selfcheck {
            return Ok(true);
        }
        let rf = self.cfg.rule_file.to_string_lossy().to_string();
        // Validate syntax via `nft -c -f` before applying standalone `inet zora_block` (NEVER `fw4 reload`).
        let (chk_code, _, chk_err) = run_cmd_bounded("nft", &["-c", "-f", &rf], 15).await?;
        if chk_code != 0 {
            return Err(format!("nft dry-run check failed: {}", chk_err.trim()));
        }
        let (apply_code, _, apply_err) = run_cmd_bounded("nft", &["-f", &rf], 15).await?;
        if apply_code != 0 {
            return Err(format!("nft apply failed: {}", apply_err.trim()));
        }
        Ok(true)
    }

    fn learn_app_ip_persist(&self, app: &str, ip: &str) {
        if app.is_empty() || ip.is_empty() || ip.contains('/') {
            return;
        }
        let path = self.state_path("app_ips.json");
        let mut doc = read_json_object_fresh(&path);
        let mut list: Vec<Value> = doc
            .get(app)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if list.iter().any(|v| v.as_str() == Some(ip)) {
            return;
        }
        list.insert(0, Value::String(ip.to_string()));
        if list.len() > MAX_APP_LEARNED_IPS {
            list.truncate(MAX_APP_LEARNED_IPS);
        }
        doc.insert(app.to_string(), Value::Array(list));
        if write_json_atomic(&path, &Value::Object(doc), 0o644).is_ok() {
            self.invalidate_path(&path);
        }
    }

    fn migrate_renamed_app_files(&self, rename_map: &HashMap<String, String>) {
        if rename_map.is_empty() {
            return;
        }
        // 1. unified appstats.json ledger (via shared RAM-cache-aware mutation helper)
        let today = format_local_day(now_unix_secs() as i64);
        let _ = self.mutate_app_ledger(&today, |ledger| {
            let mut ch = false;
            for (old, new) in rename_map {
                if old != new && ledger.rename_app(old, new) {
                    ch = true;
                }
            }
            Ok(((), ch))
        });
        for (old, new) in rename_map {
            if old != new {
                self.history_rename_app(old, new);
            }
        }
        // 2. app_ips.json
        let ips_path = self.state_path("app_ips.json");
        if ips_path.exists() {
            let mut ips = read_json_object_fresh(&ips_path);
            let moves: Vec<(String, String, Vec<Value>)> = ips
                .iter()
                .filter_map(|(old, v)| {
                    let new = rename_map.get(old)?;
                    let arr = v.as_array()?;
                    if new != old {
                        Some((old.clone(), new.clone(), arr.clone()))
                    } else {
                        None
                    }
                })
                .collect();
            if !moves.is_empty() {
                for (old, new, list) in moves {
                    ips.remove(&old);
                    let mut dst = ips
                        .get(&new)
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let mut have: HashSet<String> = dst
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect();
                    for item in list {
                        if dst.len() >= MAX_APP_LEARNED_IPS {
                            break;
                        }
                        if let Some(s) = item.as_str() {
                            if have.insert(s.to_string()) {
                                dst.push(item);
                            }
                        }
                    }
                    ips.insert(new, Value::Array(dst));
                }
                if write_json_atomic(&ips_path, &Value::Object(ips), 0o644).is_ok() {
                    self.invalidate_path(&ips_path);
                }
            }
        }
        // 3. app_qos.json
        let qos_path = self.state_path("app_qos.json");
        if qos_path.exists() {
            let mut q = read_json_object_fresh(&qos_path);
            let mut qch = false;
            if let Some(rules) = q.get_mut("rules").and_then(|v| v.as_array_mut()) {
                for r in rules.iter_mut() {
                    if let Some(robj) = r.as_object_mut() {
                        if let Some(app) = robj.get("app").and_then(|v| v.as_str()) {
                            if let Some(new_name) = rename_map.get(app) {
                                robj.insert("app".to_string(), Value::String(new_name.clone()));
                                qch = true;
                            }
                        }
                    }
                }
                if qch {
                    let mut seen: HashSet<String> = HashSet::new();
                    rules.retain(|r| {
                        let k = format!(
                            "{}|{}",
                            val_str(r.get("ip")),
                            val_str(r.get("app"))
                        );
                        seen.insert(k)
                    });
                }
            }
            if qch && write_json_atomic(&qos_path, &Value::Object(q), 0o644).is_ok() {
                self.invalidate_path(&qos_path);
            }
        }
    }

    // =========================================================================
    // 1. appdel
    // =========================================================================
    pub(crate) fn rpc_appdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("appdel") {
            return json!({"success": false, "error": e});
        }
        if !param_bool(params, "confirm", false) {
            return err_resp("confirmation required: confirm=yes");
        }
        let id = param_str(params, "id", "");
        let name_param = param_str(params, "name", "");
        if id.trim().is_empty() && name_param.trim().is_empty() {
            return err_resp("no such app");
        }

        let apps_path = self.state_path("apps.json");
        let mut doc = read_json_object_fresh(&apps_path);
        let apps = doc
            .remove("apps")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let mut keep = Vec::with_capacity(apps.len());
        let mut found = false;
        let mut blocked = false;
        let mut del_name = String::new();
        let id_trim = id.trim();
        let name_trim = name_param.trim();

        for a in apps {
            let matched = if !id_trim.is_empty() {
                json_id_opt(a.get("id")).as_deref() == Some(id_trim)
            } else {
                a.get("name")
                    .and_then(|v| v.as_str())
                    .map(|n| n == name_trim || n.eq_ignore_ascii_case(name_trim))
                    .unwrap_or(false)
            };
            if matched && !found {
                found = true;
                let protected = val_bool(a.get("curated"))
                    || val_bool(a.get("generic"))
                    || has_truthy_feed(a.get("feed"));
                if protected {
                    blocked = true;
                    keep.push(a);
                } else {
                    del_name = val_str(a.get("name"));
                }
            } else {
                keep.push(a);
            }
        }

        if !found {
            return err_resp("no such app");
        }
        if blocked {
            return err_resp("cannot delete built-in app");
        }

        doc.insert("apps".to_string(), Value::Array(keep));
        normalize_apps_doc(&mut doc);
        if let Err(e) = write_json_atomic(&apps_path, &Value::Object(doc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&apps_path);

        // Cascade delete references in app_qos.json, app_ips.json, and appstats.json.
        if !del_name.is_empty() {
            let qos_path = self.state_path("app_qos.json");
            if qos_path.exists() {
                let mut q = read_json_object_fresh(&qos_path);
                let mut qch = false;
                if let Some(rules) = q.get_mut("rules").and_then(|v| v.as_array_mut()) {
                    let before = rules.len();
                    rules.retain(|r| r.get("app").and_then(|v| v.as_str()) != Some(del_name.as_str()));
                    qch = rules.len() != before;
                }
                if qch && write_json_atomic(&qos_path, &Value::Object(q), 0o644).is_ok() {
                    self.invalidate_path(&qos_path);
                }
            }

            let ips_path = self.state_path("app_ips.json");
            if ips_path.exists() {
                let mut ips = read_json_object_fresh(&ips_path);
                if ips.remove(&del_name).is_some()
                    && write_json_atomic(&ips_path, &Value::Object(ips), 0o644).is_ok()
                {
                    self.invalidate_path(&ips_path);
                }
            }

            let today = format_local_day(now_unix_secs() as i64);
            let _ = self.mutate_app_ledger(&today, |ledger| {
                let ch = ledger.delete_app(&del_name);
                Ok(((), ch))
            });
            self.history_delete_app(&del_name);
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "appid",
            &format!("appdel removed '{del_name}'"),
        );
        ok_resp(Map::new())
    }

    // =========================================================================
    // 2. appseed
    // =========================================================================
    pub(crate) fn rpc_appseed(&self) -> Value {
        if let Err(e) = self.ensure_writable("appseed") {
            return json!({"success": false, "error": e});
        }
        let apps_path = self.state_path("apps.json");
        let mut doc = read_json_object_fresh(&apps_path);
        let renames = seed_presets_in_doc(&mut doc);
        let total = doc
            .get("apps")
            .and_then(|v| v.as_array())
            .map(Vec::len)
            .unwrap_or(0);
        if let Err(e) = write_json_atomic(&apps_path, &Value::Object(doc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&apps_path);
        self.migrate_renamed_app_files(&renames);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "appid",
            &format!("appseed seeded {} presets (total={total})", APP_PRESETS.len()),
        );
        let mut out = Map::new();
        out.insert("seeded".to_string(), Value::from(APP_PRESETS.len()));
        out.insert("total".to_string(), Value::from(total));
        out.insert("preset_ver".to_string(), Value::from(PRESET_VER));
        ok_resp(out)
    }

    // =========================================================================
    // 3. sigadd
    // =========================================================================
    pub(crate) fn rpc_sigadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("sigadd") {
            return json!({"success": false, "error": e});
        }
        let name_raw = param_str(params, "name", "");
        let cname = name_raw.trim();
        if cname.is_empty()
            || cname.len() > 64
            || cname
                .bytes()
                .any(|b| b < 0x20 || b == 0x7f || matches!(b, b'\\' | b'"' | b';' | b'{' | b'}'))
        {
            return err_resp("invalid app name");
        }
        let Some(np) = norm_proto(&param_str(params, "proto", "")) else {
            return err_resp("proto must be tcp, udp or empty");
        };
        let Some(ndp) = valid_dport(&param_str(params, "dport", "")) else {
            return err_resp("invalid dport (expected 1-65535 or lo-hi)");
        };

        let mut raw_h = param_str(params, "host", "").trim().to_string();
        let mut raw_ip = param_str(params, "ip", "").trim().to_string();
        if !raw_h.is_empty() && raw_ip.is_empty() {
            if let Some(promoted) = normalize_ip(&raw_h) {
                if !promoted.contains(':') {
                    raw_ip = promoted;
                    raw_h.clear();
                }
            }
        }
        let Some(mut nh) = valid_sig_host(&raw_h) else {
            return err_resp("invalid host (must contain a dot or brand label >= 4 chars)");
        };
        let nip = match valid_sig_ip(&raw_ip) {
            Ok(v) => v,
            Err(e) => return err_resp(e),
        };
        if !nip.is_empty() && nh == nip {
            nh.clear();
        }

        let apps_path = self.state_path("apps.json");
        let mut doc = read_json_object_fresh(&apps_path);
        let mut seq = val_u64(doc.get("seq"));
        let mut apps = doc
            .remove("apps")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let sig = make_sig_val(&np, &ndp, &nh, &nip, true);
        let sig_obj = sig.as_object().cloned().unwrap_or_default();

        let (created, target_name, sig_count) = if let Some(idx) = find_app_idx_ci(&apps, cname) {
            let target_cls = val_str(apps[idx].get("class"));
            if nip.is_empty() && !sig_usable(&nh, &nip, &ndp, &target_cls) {
                return err_resp(
                    "that would match everything: give a hostname, IP/CIDR, or a game port",
                );
            }
            let Some(target) = apps[idx].as_object_mut() else {
                return err_resp("corrupt app entry");
            };
            let existing = target
                .remove("sigs")
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            let mut replaced = false;
            let mut keep: Vec<Value> = Vec::with_capacity(existing.len() + 1);
            for ex in existing {
                let is_same = ex
                    .as_object()
                    .map(|eo| {
                        let ex_h = val_str(eo.get("host"))
                            .to_ascii_lowercase()
                            .trim_end_matches('.')
                            .to_string();
                        let ex_ip = val_str(eo.get("ip"));
                        let ex_p = val_str(eo.get("proto"));
                        let ex_dp = val_str(eo.get("dport"));
                        let ex_dict = val_str(eo.get("dict"));
                        ex_dict.is_empty()
                            && ex_dp == ndp
                            && ((ex_p == np && ex_h == nh && ex_ip == nip)
                                || (!nip.is_empty() && ex_ip == nip && ex_p == np)
                                || (!nh.is_empty()
                                    && !nip.is_empty()
                                    && ex_h == nh
                                    && ex_ip.is_empty()))
                    })
                    .unwrap_or(false);
                if is_same {
                    if !replaced {
                        keep.push(sig.clone());
                        replaced = true;
                    }
                } else {
                    keep.push(ex);
                }
            }
            if !replaced {
                keep.push(sig);
            }
            let cnt = keep.len();
            target.insert("sigs".to_string(), Value::Array(keep));

            let mut excl_set = excluded_to_set(target.get("excluded"));
            excl_set.remove(&sig_excl_key(&sig_obj));
            if !nh.is_empty() && ndp.is_empty() && nip.is_empty() {
                excl_set.remove(&format!("{nh}|tcp|||"));
                excl_set.remove(&format!("{nh}||||"));
            }
            set_excluded_field(target, &excl_set);
            (false, val_str(target.get("name")), cnt)
        } else {
            if nip.is_empty() && !sig_usable(&nh, &nip, &ndp, "other") {
                return err_resp(
                    "that would match everything: give a hostname, IP/CIDR, or a game port",
                );
            }
            seq += 1;
            apps.push(json!({
                "id": seq,
                "name": cname,
                "class": "other",
                "sigs": [sig],
                "curated": false,
                "generic": false,
            }));
            (true, cname.to_string(), 1)
        };

        doc.insert("seq".to_string(), Value::from(seq));
        doc.insert("apps".to_string(), Value::Array(apps));
        normalize_apps_doc(&mut doc);
        if let Err(e) = write_json_atomic(&apps_path, &Value::Object(doc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&apps_path);

        if !nip.is_empty() && !nip.contains('/') {
            self.learn_app_ip_persist(&target_name, &nip);
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "appid",
            &format!("sigadd app='{target_name}' host='{nh}' ip='{nip}' dport='{ndp}'"),
        );
        let mut out = Map::new();
        out.insert("count".to_string(), Value::from(sig_count));
        out.insert("created".to_string(), Value::Bool(created));
        out.insert("name".to_string(), Value::String(target_name));
        out.insert("reclassified".to_string(), Value::from(0));
        ok_resp(out)
    }

    // =========================================================================
    // 4. sigdel
    // =========================================================================
    pub(crate) fn rpc_sigdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("sigdel") {
            return json!({"success": false, "error": e});
        }
        let name = param_str(params, "name", "");
        let idx = param_usize(params, "idx", 0);
        if name.is_empty() {
            return err_resp("no such app");
        }

        let apps_path = self.state_path("apps.json");
        let mut doc = read_json_object_fresh(&apps_path);
        let mut apps = doc
            .remove("apps")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let mut result: Option<(usize, usize)> = None;
        let mut found_app = false;
        for a in &mut apps {
            let Some(obj) = a.as_object_mut() else {
                continue;
            };
            if obj.get("name").and_then(|v| v.as_str()) != Some(name.as_str()) {
                continue;
            }
            found_app = true;
            let mut sigs = obj
                .remove("sigs")
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            if idx == 0 || idx > sigs.len() {
                return err_resp("no such signature");
            }
            let removed = sigs.remove(idx - 1);
            let mut excl_set = excluded_to_set(obj.get("excluded"));
            if let Some(robj) = removed.as_object() {
                let is_builtin = val_bool(obj.get("curated")) || has_truthy_feed(obj.get("feed"));
                if is_builtin && !val_bool(robj.get("manual")) {
                    let k = sig_excl_key(robj);
                    if !k.is_empty() && k != "||||" {
                        excl_set.insert(k);
                    }
                }
            }
            set_excluded_field(obj, &excl_set);
            let cnt = sigs.len();
            let excl_cnt = excl_set.len();
            obj.insert("sigs".to_string(), Value::Array(sigs));
            result = Some((cnt, excl_cnt));
            break;
        }

        if !found_app {
            return err_resp("no such app");
        }
        let Some((count, excluded_count)) = result else {
            return err_resp("no such signature");
        };

        doc.insert("apps".to_string(), Value::Array(apps));
        normalize_apps_doc(&mut doc);
        if let Err(e) = write_json_atomic(&apps_path, &Value::Object(doc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&apps_path);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "appid",
            &format!("sigdel app='{name}' idx={idx} remaining={count}"),
        );
        let mut out = Map::new();
        out.insert("count".to_string(), Value::from(count));
        out.insert("excluded_count".to_string(), Value::from(excluded_count));
        ok_resp(out)
    }

    // =========================================================================
    // 5. sigrestore
    // =========================================================================
    pub(crate) fn rpc_sigrestore(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("sigrestore") {
            return json!({"success": false, "error": e});
        }
        let raw_name = param_str(params, "name", "");
        let cname = raw_name.trim();
        if cname.is_empty() {
            return err_resp("no such app");
        }

        let apps_path = self.state_path("apps.json");
        let mut doc = read_json_object_fresh(&apps_path);
        let mut apps = doc
            .remove("apps")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let Some(idx) = find_app_idx_ci(&apps, cname) else {
            return err_resp("no such app");
        };
        let (target_name, is_curated) = match apps[idx].as_object_mut() {
            Some(obj) => {
                obj.remove("excluded");
                (val_str(obj.get("name")), val_bool(obj.get("curated")))
            }
            None => return err_resp("no such app"),
        };

        doc.insert("apps".to_string(), Value::Array(apps));
        let mut preset_renames = HashMap::new();
        if is_curated {
            preset_renames = seed_presets_in_doc(&mut doc);
        } else {
            normalize_apps_doc(&mut doc);
        }

        let sig_count = doc
            .get("apps")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter().find(|a| {
                    a.get("name").and_then(|n| n.as_str()) == Some(target_name.as_str())
                })
            })
            .and_then(|a| a.get("sigs"))
            .and_then(|v| v.as_array())
            .map(Vec::len)
            .unwrap_or(0);

        if let Err(e) = write_json_atomic(&apps_path, &Value::Object(doc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&apps_path);
        self.migrate_renamed_app_files(&preset_renames);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "appid",
            &format!("sigrestore app='{target_name}' sigs={sig_count}"),
        );
        let mut out = Map::new();
        out.insert("ok".to_string(), Value::Bool(true));
        out.insert("name".to_string(), Value::String(target_name));
        out.insert("count".to_string(), Value::from(sig_count));
        out.insert("excluded".to_string(), Value::Array(Vec::new()));
        ok_resp(out)
    }

    // =========================================================================
    // 6. feedadd
    // =========================================================================
    pub(crate) fn rpc_feedadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("feedadd") {
            return json!({"success": false, "error": e});
        }
        let url_raw = param_str(params, "url", "");
        let url = url_raw.trim();
        if url.is_empty() {
            return err_resp("url required");
        }
        if let Err(why) = validate_feed_url(&self.state_path("uploads"), url, false) {
            return err_resp(why);
        }

        let interval = match params.get("interval") {
            None | Some(Value::Null) => 86400u64,
            Some(Value::String(s)) if s.trim().is_empty() => 86400u64,
            _ => match param_i64(params, "interval") {
                Some(v) if v >= 0 => v as u64,
                _ => return err_resp("invalid interval"),
            },
        };

        let raw_kind = param_str(params, "kind", "ip");
        let kind = match raw_kind.as_str() {
            "ip" | "domain" | "app" | "geosite" | "urlpack" => raw_kind,
            _ => "ip".to_string(),
        };
        let name_in = param_str(params, "name", "");
        let name = if name_in.trim().is_empty() {
            url.to_string()
        } else {
            name_in.trim().to_string()
        };
        let cls = param_str(params, "cls", "");

        let feeds_path = self.state_path("feeds.json");
        let mut fdoc = read_json_object_fresh(&feeds_path);
        let seq = val_u64(fdoc.get("seq")) + 1;
        let mut feeds = fdoc
            .remove("feeds")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let mut item = Map::new();
        item.insert("id".to_string(), Value::from(seq));
        item.insert("name".to_string(), Value::String(name.clone()));
        item.insert("url".to_string(), Value::String(url.to_string()));
        item.insert("enabled".to_string(), Value::Bool(true));
        item.insert("interval".to_string(), Value::from(interval));
        item.insert("kind".to_string(), Value::String(kind.clone()));
        if !cls.trim().is_empty() {
            item.insert("cls".to_string(), Value::String(cls.trim().to_string()));
        }
        feeds.push(Value::Object(item));

        fdoc.insert("seq".to_string(), Value::from(seq));
        fdoc.insert("feeds".to_string(), Value::Array(feeds));
        if let Err(e) = write_json_atomic(&feeds_path, &Value::Object(fdoc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&feeds_path);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "feeds",
            &format!("feedadd id={seq} kind={kind} name='{name}'"),
        );
        let mut out = Map::new();
        out.insert("id".to_string(), Value::from(seq));
        ok_resp(out)
    }

    // =========================================================================
    // 7. feeddel
    // =========================================================================
    pub(crate) async fn rpc_feeddel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("feeddel") {
            return json!({"success": false, "error": e});
        }
        let sid = param_str(params, "id", "");
        if sid.trim().is_empty() {
            return err_resp("no such feed");
        }
        let sid = sid.trim();

        let feeds_path = self.state_path("feeds.json");
        let mut fdoc = read_json_object_fresh(&feeds_path);
        let feeds = fdoc
            .remove("feeds")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let mut keep = Vec::with_capacity(feeds.len());
        let mut gone: Option<Value> = None;
        for fd in feeds {
            if gone.is_none() && json_id_opt(fd.get("id")).as_deref() == Some(sid) {
                gone = Some(fd);
            } else {
                keep.push(fd);
            }
        }
        let Some(gone_fd) = gone else {
            return err_resp("no such feed");
        };

        // Prune feed-owned domains before removing the feed record.
        let now = now_unix_secs();
        let dom_path = self.state_path("domains.json");
        if dom_path.exists() {
            let mut ddoc = match try_read_json_object_fresh(&dom_path, MAX_DOMAINS_JSON_RW_BYTES) {
                Ok(doc) => doc,
                Err(e) => return err_resp(e),
            };
            let mut dch = 0usize;
            if let Some(names) = ddoc.get_mut("names").and_then(|v| v.as_object_mut()) {
                let to_del: Vec<String> = names
                    .iter()
                    .filter(|(_, v)| domain_entry_feed(v) == sid)
                    .map(|(k, _)| k.clone())
                    .collect();
                for k in to_del {
                    names.remove(&k);
                    dch += 1;
                }
            }
            if let Some(allow) = ddoc.get_mut("allow").and_then(|v| v.as_object_mut()) {
                let to_del: Vec<String> = allow
                    .iter()
                    .filter(|(_, v)| {
                        v.as_object()
                            .map(|m| feed_id_str(m.get("feed")) == sid)
                            .unwrap_or(false)
                    })
                    .map(|(k, _)| k.clone())
                    .collect();
                for k in to_del {
                    allow.remove(&k);
                    dch += 1;
                }
            }
            if dch > 0 {
                if let Err(e) = self.save_domains_and_render(&ddoc, now) {
                    return err_resp(e);
                }
                let _ = fs::remove_file(self.tmp_path("zora-dnshits-cache.json"));
                if self.cfg.run_nft_selfcheck {
                    let _ = std::process::Command::new("killall")
                        .args(["-HUP", "dnsmasq"])
                        .status();
                }
            }
        }

        // Unlink local upload file safely if this feed used upload:// or file://.../uploads/.
        if let Some(url) = gone_fd.get("url").and_then(|v| v.as_str()) {
            if let Ok(FeedSource::Local(p)) =
                validate_feed_url(&self.state_path("uploads"), url, true)
            {
                let _ = fs::remove_file(p);
            }
        }

        fdoc.insert("feeds".to_string(), Value::Array(keep));
        if let Err(e) = write_json_atomic(&feeds_path, &Value::Object(fdoc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&feeds_path);

        // Prune feed-owned blocked IPs.
        let ip_path = self.state_path("blocked_ips.json");
        if ip_path.exists() {
            let mut ips = read_json_object_fresh(&ip_path);
            let before = ips.len();
            ips.retain(|_, v| {
                v.as_object()
                    .map(|m| feed_id_str(m.get("feed")) != sid)
                    .unwrap_or(true)
            });
            if ips.len() != before {
                if write_json_atomic(&ip_path, &Value::Object(ips), 0o644).is_ok() {
                    self.invalidate_path(&ip_path);
                }
                // Atomically reconcile standalone `inet zora_block` (NEVER `fw4 reload`!).
                let _ = self.reconcile_zora_block().await;
            }
        }

        // Prune feed-owned apps.
        let apps_path = self.state_path("apps.json");
        if apps_path.exists() {
            let mut adoc = read_json_object_fresh(&apps_path);
            let mut ach = false;
            if let Some(apps) = adoc.get_mut("apps").and_then(|v| v.as_array_mut()) {
                let before = apps.len();
                apps.retain(|a| feed_id_str(a.get("feed")) != sid);
                ach = apps.len() != before;
            }
            if ach && write_json_atomic(&apps_path, &Value::Object(adoc), 0o644).is_ok() {
                self.invalidate_path(&apps_path);
            }
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "feeds",
            &format!("feeddel id={sid}"),
        );
        ok_resp(Map::new())
    }

    // =========================================================================
    // 8. feedset
    // =========================================================================
    pub(crate) fn rpc_feedset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("feedset") {
            return json!({"success": false, "error": e});
        }
        let sid = param_str(params, "id", "");
        let sid = sid.trim();
        if sid.is_empty() {
            return err_resp("no such feed");
        }

        let has_interval = match params.get("interval") {
            None | Some(Value::Null) => false,
            Some(Value::String(s)) => !s.trim().is_empty(),
            _ => true,
        };
        let has_enabled = matches!(params.get("enabled"), Some(v) if !v.is_null());

        let parsed_iv = if has_interval {
            match param_i64(params, "interval") {
                Some(v) if v >= 0 => Some(v as u64),
                _ => return err_resp("invalid interval"),
            }
        } else {
            None
        };
        if parsed_iv.is_none() && !has_enabled {
            return err_resp("invalid interval");
        }

        let feeds_path = self.state_path("feeds.json");
        let mut fdoc = read_json_object_fresh(&feeds_path);
        let mut feeds = fdoc
            .remove("feeds")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let mut updated: Option<(Value, u64, bool)> = None;
        for fd in &mut feeds {
            if json_id_opt(fd.get("id")).as_deref() != Some(sid) {
                continue;
            }
            if let Some(obj) = fd.as_object_mut() {
                if let Some(iv) = parsed_iv {
                    obj.insert("interval".to_string(), Value::from(iv));
                }
                if has_enabled {
                    let en = param_bool(params, "enabled", true);
                    obj.insert("enabled".to_string(), Value::Bool(en));
                }
                let final_id = obj.get("id").cloned().unwrap_or_else(|| json!(sid));
                let final_iv = val_u64(obj.get("interval"));
                let final_en = obj.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                updated = Some((final_id, final_iv, final_en));
                break;
            }
        }

        let Some((fid_val, final_iv, final_en)) = updated else {
            return err_resp("no such feed");
        };

        fdoc.insert("feeds".to_string(), Value::Array(feeds));
        if let Err(e) = write_json_atomic(&feeds_path, &Value::Object(fdoc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&feeds_path);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "feeds",
            &format!("feedset id={sid} interval={final_iv} enabled={final_en}"),
        );
        let mut out = Map::new();
        out.insert("id".to_string(), fid_val);
        out.insert("interval".to_string(), Value::from(final_iv));
        out.insert("enabled".to_string(), Value::Bool(final_en));
        ok_resp(out)
    }

    // =========================================================================
    // 9. feedrefresh
    // =========================================================================
    pub(crate) async fn rpc_feedrefresh(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("feedrefresh") {
            return json!({"success": false, "error": e});
        }
        let sid = param_str(params, "id", "");
        let sid = sid.trim();
        if sid.is_empty() {
            return err_resp("no such feed");
        }

        let now = now_unix_secs();
        let feeds_path = self.state_path("feeds.json");
        let mut fdoc = read_json_object_fresh(&feeds_path);
        let mut feeds = fdoc
            .remove("feeds")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let Some(fd_idx) = feeds
            .iter()
            .position(|fd| json_id_opt(fd.get("id")).as_deref() == Some(sid))
        else {
            return err_resp("no such feed");
        };

        let fd_name = val_str(feeds[fd_idx].get("name"));
        let fd_url = val_str(feeds[fd_idx].get("url"));
        let fd_kind = {
            let k = val_str(feeds[fd_idx].get("kind"));
            if k.is_empty() {
                "ip".to_string()
            } else {
                k
            }
        };
        let fd_cls = val_str(feeds[fd_idx].get("cls"));
        let fid_str = json_id_opt(feeds[fd_idx].get("id")).unwrap_or_else(|| sid.to_string());

        let record_fail = |fdoc: &mut Map<String, Value>,
                           feeds: &mut Vec<Value>,
                           msg: &str|
         -> Value {
            if let Some(obj) = feeds[fd_idx].as_object_mut() {
                obj.insert("last_error".to_string(), Value::String(msg.to_string()));
                obj.insert("last_err_ts".to_string(), Value::from(now));
            }
            fdoc.insert("feeds".to_string(), Value::Array(feeds.clone()));
            let _ = write_json_atomic(&feeds_path, &Value::Object(fdoc.clone()), 0o644);
            self.invalidate_path(&feeds_path);
            append_evlog(
                &self.cfg.tmp_dir,
                "error",
                "feeds",
                &format!("feedrefresh failed kind={fd_kind} id={fid_str}: {msg}"),
            );
            err_resp(msg)
        };

        // Fetch raw bytes with SSRF guard / upload traversal guard and 32 MiB cap.
        let timeout_s = match fd_kind.as_str() {
            "geosite" => 120,
            "urlpack" => 90,
            _ => 60,
        };
        let raw_bytes = match validate_feed_url(&self.state_path("uploads"), &fd_url, true) {
            Err(why) => return record_fail(&mut fdoc, &mut feeds, &why),
            Ok(FeedSource::Local(path)) => {
                let mut opts = fs::OpenOptions::new();
                opts.read(true);
                #[cfg(unix)]
                opts.custom_flags(libc::O_NOFOLLOW);
                let mut f = match opts.open(&path) {
                    Ok(f) => f,
                    Err(_) => return record_fail(&mut fdoc, &mut feeds, "cannot read upload file"),
                };
                match f.metadata() {
                    Err(_) => return record_fail(&mut fdoc, &mut feeds, "upload file not found"),
                    Ok(m) if !m.is_file() => {
                        return record_fail(&mut fdoc, &mut feeds, "cannot read upload file")
                    }
                    Ok(m) if m.len() > MAX_FEED_BYTES => {
                        return record_fail(&mut fdoc, &mut feeds, "feed exceeds 32MB limit")
                    }
                    Ok(_) => {
                        let mut b = Vec::new();
                        match f.read_to_end(&mut b) {
                            Ok(_) => b,
                            Err(_) => {
                                return record_fail(&mut fdoc, &mut feeds, "cannot read upload file")
                            }
                        }
                    }
                }
            }
            Ok(FeedSource::Remote(safe_url)) => {
                let tmp_file = self.tmp_path(&format!(
                    "zora-feed.{}.{}.tmp",
                    std::process::id(),
                    now
                ));
                let dl = http_download_to_file(&safe_url, &tmp_file, MAX_FEED_BYTES, timeout_s).await;
                let res = match dl {
                    Ok(_) => fs::read(&tmp_file).map_err(|_| "download failed".to_string()),
                    Err(e) => Err(e),
                };
                let _ = fs::remove_file(&tmp_file);
                match res {
                    Ok(b) => b,
                    Err(e) => return record_fail(&mut fdoc, &mut feeds, &e),
                }
            }
        };

        // --- AppID feed kinds: geosite / urlpack / app ---
        if fd_kind == "geosite" {
            if raw_bytes.len() < 32 {
                return record_fail(&mut fdoc, &mut feeds, "download failed");
            }
            let cats = parse_geosite_categories(&raw_bytes);
            if cats.is_empty() {
                return record_fail(&mut fdoc, &mut feeds, "no categories in file");
            }
            let entries: Vec<(String, String, Vec<String>, bool)> = cats
                .into_iter()
                .map(|(code, doms)| (code, String::new(), doms, false))
                .collect();
            let apps_path = self.state_path("apps.json");
            let mut adoc = read_json_object_fresh(&apps_path);
            let (made, merged, skipped) =
                merge_multi_app_feed(&mut adoc, &fid_str, &fd_cls, entries, true);
            if let Err(e) = write_json_atomic(&apps_path, &Value::Object(adoc), 0o644) {
                return record_fail(&mut fdoc, &mut feeds, &e);
            }
            self.invalidate_path(&apps_path);

            let total = made + merged;
            if let Some(obj) = feeds[fd_idx].as_object_mut() {
                obj.insert("last".to_string(), Value::from(now));
                obj.insert("last_count".to_string(), Value::from(total));
                obj.remove("last_error");
                obj.remove("last_err_ts");
            }
            fdoc.insert("feeds".to_string(), Value::Array(feeds));
            let _ = write_json_atomic(&feeds_path, &Value::Object(fdoc), 0o644);
            self.invalidate_path(&feeds_path);
            append_evlog(
                &self.cfg.tmp_dir,
                "info",
                "feeds",
                &format!("feedrefresh geosite id={fid_str} added={made} merged={merged}"),
            );
            let mut out = Map::new();
            out.insert("added".to_string(), Value::from(made));
            out.insert("merged".to_string(), Value::from(merged));
            out.insert("skipped".to_string(), Value::from(skipped));
            out.insert("total".to_string(), Value::from(total));
            return ok_resp(out);
        }

        if fd_kind == "urlpack" {
            if raw_bytes.len() < 16 {
                return record_fail(&mut fdoc, &mut feeds, "download failed");
            }
            let raw_str = String::from_utf8_lossy(&raw_bytes);
            let parsed = parse_urlpack(&raw_str);
            if parsed.is_empty() {
                return record_fail(&mut fdoc, &mut feeds, "no apps in urlpack");
            }
            let entries: Vec<(String, String, Vec<String>, bool)> = parsed
                .into_iter()
                .map(|(name, app)| (name, app.class, app.domains, true))
                .collect();
            let apps_path = self.state_path("apps.json");
            let mut adoc = read_json_object_fresh(&apps_path);
            let (made, merged, skipped) =
                merge_multi_app_feed(&mut adoc, &fid_str, &fd_cls, entries, false);
            if let Err(e) = write_json_atomic(&apps_path, &Value::Object(adoc), 0o644) {
                return record_fail(&mut fdoc, &mut feeds, &e);
            }
            self.invalidate_path(&apps_path);

            let total = made + merged;
            if let Some(obj) = feeds[fd_idx].as_object_mut() {
                obj.insert("last".to_string(), Value::from(now));
                obj.insert("last_count".to_string(), Value::from(total));
                obj.remove("last_error");
                obj.remove("last_err_ts");
            }
            fdoc.insert("feeds".to_string(), Value::Array(feeds));
            let _ = write_json_atomic(&feeds_path, &Value::Object(fdoc), 0o644);
            self.invalidate_path(&feeds_path);
            append_evlog(
                &self.cfg.tmp_dir,
                "info",
                "feeds",
                &format!("feedrefresh urlpack id={fid_str} added={made} merged={merged}"),
            );
            let mut out = Map::new();
            out.insert("added".to_string(), Value::from(made));
            out.insert("merged".to_string(), Value::from(merged));
            out.insert("skipped".to_string(), Value::from(skipped));
            out.insert("total".to_string(), Value::from(total));
            return ok_resp(out);
        }

        if fd_kind == "app" {
            let raw_str = String::from_utf8_lossy(&raw_bytes);
            let doms = parse_app_domain_list(&raw_str);
            if doms.is_empty() {
                return record_fail(&mut fdoc, &mut feeds, "no domains in list");
            }
            let apps_path = self.state_path("apps.json");
            let mut adoc = read_json_object_fresh(&apps_path);
            let mut seq = val_u64(adoc.get("seq"));
            let mut apps = adoc
                .remove("apps")
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            let sigs: Vec<Value> = doms
                .iter()
                .map(|d| make_sig_val("tcp", "", d, "", false))
                .collect();
            let count = sigs.len();
            let cls = if fd_cls.is_empty() {
                "other".to_string()
            } else {
                fd_cls.clone()
            };
            let mut updated_existing = false;
            for a in &mut apps {
                if let Some(obj) = a.as_object_mut() {
                    if obj.get("name").and_then(|v| v.as_str()) == Some(fd_name.as_str()) {
                        obj.insert("sigs".to_string(), Value::Array(sigs.clone()));
                        if !fd_cls.is_empty() {
                            obj.insert("class".to_string(), Value::String(fd_cls.clone()));
                        }
                        obj.insert("feed".to_string(), Value::String(fid_str.clone()));
                        updated_existing = true;
                        break;
                    }
                }
            }
            if !updated_existing {
                seq += 1;
                apps.push(json!({
                    "id": seq,
                    "name": fd_name,
                    "class": cls,
                    "sigs": sigs,
                    "feed": fid_str,
                }));
            }
            adoc.insert("seq".to_string(), Value::from(seq));
            adoc.insert("apps".to_string(), Value::Array(apps));
            normalize_apps_doc(&mut adoc);
            if let Err(e) = write_json_atomic(&apps_path, &Value::Object(adoc), 0o644) {
                return record_fail(&mut fdoc, &mut feeds, &e);
            }
            self.invalidate_path(&apps_path);

            if let Some(obj) = feeds[fd_idx].as_object_mut() {
                obj.insert("last".to_string(), Value::from(now));
                obj.insert("last_count".to_string(), Value::from(count));
                obj.remove("last_error");
                obj.remove("last_err_ts");
            }
            fdoc.insert("feeds".to_string(), Value::Array(feeds));
            let _ = write_json_atomic(&feeds_path, &Value::Object(fdoc), 0o644);
            self.invalidate_path(&feeds_path);
            append_evlog(
                &self.cfg.tmp_dir,
                "info",
                "feeds",
                &format!("feedrefresh app id={fid_str} sigs={count}"),
            );
            let mut out = Map::new();
            out.insert("added".to_string(), Value::from(count));
            out.insert("merged".to_string(), Value::from(count));
            out.insert("total".to_string(), Value::from(count));
            return ok_resp(out);
        }

        // --- IP / Domain feeds ---
        if raw_bytes.is_empty() {
            return record_fail(&mut fdoc, &mut feeds, "download failed");
        }
        let raw_str = String::from_utf8_lossy(&raw_bytes);
        let is_dom_kind = fd_kind == "domain";
        let trusted = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));

        let mut wanted_ips: BTreeSet<String> = BTreeSet::new();
        let mut wanted_doms: BTreeSet<String> = BTreeSet::new();
        let mut wanted_allow: BTreeSet<String> = BTreeSet::new();
        let mut overflow_seen: HashSet<String> = HashSet::new();
        let mut skipped: usize = 0;
        let mut raw_total: usize = 0;
        let mut truncated = false;

        for line in raw_str.lines() {
            if is_dom_kind {
                match parse_adblock_line(line) {
                    AdblockLine::Comment => {}
                    AdblockLine::Skip => skipped += 1,
                    AdblockLine::Block(dom) => {
                        if !wanted_doms.contains(&dom) && !overflow_seen.contains(&dom) {
                            raw_total += 1;
                            if wanted_doms.len() < MAX_DOMAIN_FEED_ITEMS {
                                wanted_doms.insert(dom);
                            } else {
                                overflow_seen.insert(dom);
                                truncated = true;
                            }
                        }
                    }
                    AdblockLine::Allow(dom) => {
                        if !wanted_allow.contains(&dom) {
                            if wanted_allow.len() < MAX_FEED_ALLOW_ITEMS {
                                wanted_allow.insert(dom);
                            } else {
                                skipped += 1;
                                truncated = true;
                            }
                        }
                    }
                }
            } else {
                let clean = line
                    .split('#')
                    .next()
                    .unwrap_or("")
                    .split("//")
                    .next()
                    .unwrap_or("");
                for tok in clean.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';')) {
                    if tok.is_empty() {
                        continue;
                    }
                    if let Some(norm) = normalize_ip(tok) {
                        if !feed_skip_ip(&norm)
                            && !is_trusted_proxy_target(&norm, &trusted)
                            && !wanted_ips.contains(&norm)
                        {
                            if wanted_ips.len() >= MAX_FEED_ITEMS {
                                truncated = true;
                                break;
                            }
                            wanted_ips.insert(norm);
                        }
                    }
                }
                if truncated {
                    break;
                }
            }
        }

        if wanted_ips.is_empty() && wanted_doms.is_empty() && wanted_allow.is_empty() {
            return record_fail(&mut fdoc, &mut feeds, "nothing usable in feed");
        }

        // Anti-truncation / shrink guard (>100 prior items shrinking below 50%).
        let ip_path = self.state_path("blocked_ips.json");
        let mut ips = read_json_object_fresh(&ip_path);
        if !is_dom_kind {
            let prev_ip = ips
                .values()
                .filter(|v| {
                    v.as_object()
                        .map(|m| feed_id_str(m.get("feed")) == fid_str)
                        .unwrap_or(false)
                })
                .count();
            if prev_ip > 100 && wanted_ips.len() < prev_ip / 2 {
                let msg = format!(
                    "feed shrank from {prev_ip} to {}, keeping the old list",
                    wanted_ips.len()
                );
                return record_fail(&mut fdoc, &mut feeds, &msg);
            }
        }

        let dom_path = self.state_path("domains.json");
        let mut ddoc = if is_dom_kind || !wanted_doms.is_empty() || !wanted_allow.is_empty() {
            match try_read_json_object_fresh(&dom_path, MAX_DOMAINS_JSON_RW_BYTES) {
                Ok(doc) => doc,
                Err(e) => return record_fail(&mut fdoc, &mut feeds, &e),
            }
        } else {
            Map::new()
        };
        if is_dom_kind || !wanted_doms.is_empty() {
            let prev_dom = ddoc
                .get("names")
                .and_then(|v| v.as_object())
                .map(|m| {
                    m.values()
                        .filter(|v| domain_entry_feed(v) == fid_str)
                        .count()
                })
                .unwrap_or(0);
            if prev_dom > 100 && wanted_doms.len() < prev_dom / 2 {
                let msg = format!(
                    "domain feed shrank from {prev_dom} to {}, keeping the old list",
                    wanted_doms.len()
                );
                return record_fail(&mut fdoc, &mut feeds, &msg);
            }
        }

        // Reconcile IP state (whole-source replace for `fid_str`).
        let mut added_ips: Vec<String> = Vec::new();
        let mut removed_ips: Vec<String> = Vec::new();
        let remove_keys: Vec<String> = ips
            .iter()
            .filter(|(ip, v)| {
                v.as_object()
                    .map(|m| feed_id_str(m.get("feed")) == fid_str)
                    .unwrap_or(false)
                    && !wanted_ips.contains(ip.as_str())
            })
            .map(|(k, _)| k.clone())
            .collect();
        for k in remove_keys {
            ips.remove(&k);
            removed_ips.push(k);
        }
        for ip in &wanted_ips {
            if !ips.contains_key(ip) {
                ips.insert(
                    ip.clone(),
                    json!({
                        "since": now,
                        "note": format!("feed: {fd_name}"),
                        "source": "feed",
                        "feed": fid_str,
                    }),
                );
                added_ips.push(ip.clone());
            }
        }

        // Reconcile domain state (preserving persistent manual allowlist entries).
        let mut dch = 0usize;
        if is_dom_kind || !wanted_doms.is_empty() || !wanted_allow.is_empty() {
            if !ddoc.contains_key("enabled") {
                ddoc.insert("enabled".to_string(), Value::Bool(true));
            }
            if !ddoc.contains_key("paused_until") {
                ddoc.insert("paused_until".to_string(), Value::from(0));
            }
            let mut names = ddoc
                .remove("names")
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            let mut allow = ddoc
                .remove("allow")
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();

            let stale_names: Vec<String> = names
                .iter()
                .filter(|(k, v)| domain_entry_feed(v) == fid_str && !wanted_doms.contains(k.as_str()))
                .map(|(k, _)| k.clone())
                .collect();
            for k in stale_names {
                names.remove(&k);
                dch += 1;
            }
            let mut dom_cnt = names.len();
            let mut compacted = false;
            for dom in &wanted_doms {
                match names.get(dom) {
                    None => {
                        if dom_cnt >= MAX_DOMAIN_FEED_ITEMS {
                            break;
                        }
                        names.insert(dom.clone(), Value::String(fid_str.clone()));
                        dom_cnt += 1;
                        dch += 1;
                    }
                    Some(Value::Object(m)) if feed_id_str(m.get("feed")) == fid_str => {
                        names.insert(dom.clone(), Value::String(fid_str.clone()));
                        compacted = true;
                    }
                    _ => {}
                }
            }

            let stale_allow: Vec<String> = allow
                .iter()
                .filter(|(k, v)| {
                    v.as_object()
                        .map(|m| feed_id_str(m.get("feed")) == fid_str)
                        .unwrap_or(false)
                        && !wanted_allow.contains(k.as_str())
                })
                .map(|(k, _)| k.clone())
                .collect();
            for k in stale_allow {
                allow.remove(&k);
                dch += 1;
            }
            for al in &wanted_allow {
                if !allow.contains_key(al) {
                    allow.insert(
                        al.clone(),
                        json!({
                            "since": now,
                            "feed": fid_str,
                            "note": format!("feed: {fd_name}"),
                        }),
                    );
                    dch += 1;
                }
            }

            ddoc.insert("names".to_string(), Value::Object(names));
            ddoc.insert("allow".to_string(), Value::Object(allow));
            if dch > 0 || compacted {
                if let Err(e) = self.save_domains_and_render(&ddoc, now) {
                    return record_fail(&mut fdoc, &mut feeds, &e);
                }
            }
        }

        let last_total = if is_dom_kind { raw_total } else { wanted_ips.len() };
        if let Some(obj) = feeds[fd_idx].as_object_mut() {
            obj.insert("last".to_string(), Value::from(now));
            obj.insert(
                "last_count".to_string(),
                Value::from(if is_dom_kind {
                    wanted_doms.len()
                } else {
                    added_ips.len()
                }),
            );
            obj.insert("last_total".to_string(), Value::from(last_total));
            obj.insert(
                "last_skipped".to_string(),
                Value::from(if is_dom_kind { skipped } else { 0 }),
            );
            obj.insert(
                "last_allow".to_string(),
                Value::from(if is_dom_kind { wanted_allow.len() } else { 0 }),
            );
            obj.insert("last_truncated".to_string(), Value::Bool(truncated));
            obj.remove("last_error");
            obj.remove("last_err_ts");
        }
        fdoc.insert("feeds".to_string(), Value::Array(feeds));
        if let Err(e) = write_json_atomic(&feeds_path, &Value::Object(fdoc), 0o644) {
            return err_resp(e);
        }
        self.invalidate_path(&feeds_path);

        if !added_ips.is_empty() || !removed_ips.is_empty() {
            if let Err(e) = write_json_atomic(&ip_path, &Value::Object(ips), 0o644) {
                return err_resp(e);
            }
            self.invalidate_path(&ip_path);
            // Atomically reconcile standalone `inet zora_block` with coalesced disjoint intervals
            // (validates in tmpfs via `nft -c -f` and reloads standalone table; NEVER `fw4 reload`!).
            let _ = self.reconcile_zora_block().await;
        }

        if dch > 0 {
            let _ = self.feeds_sighup_dnsmasq().await;
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "feeds",
            &format!(
                "feedrefresh kind={fd_kind} id={fid_str} added={} removed={} domains={dch} truncated={truncated}",
                added_ips.len(),
                removed_ips.len()
            ),
        );
        let mut out = Map::new();
        out.insert("added".to_string(), Value::from(added_ips.len()));
        out.insert("removed".to_string(), Value::from(removed_ips.len()));
        out.insert("total".to_string(), Value::from(last_total));
        out.insert("domains".to_string(), Value::from(dch));
        out.insert("skipped".to_string(), Value::from(skipped));
        out.insert("truncated".to_string(), Value::Bool(truncated));
        out.insert(
            "cap".to_string(),
            Value::from(if is_dom_kind {
                MAX_DOMAIN_FEED_ITEMS
            } else {
                MAX_FEED_ITEMS
            }),
        );
        ok_resp(out)
    }

    // =========================================================================
    // 10. fix
    // =========================================================================
    pub(crate) async fn rpc_fix(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("fix") {
            return json!({"success": false, "error": e});
        }
        let id_raw = param_str(params, "id", "");
        let id = id_raw.trim();
        self.snapshots.clear();
        self.summaries.clear();

        match id {
            "state" => {
                if let Err(e) = fs::create_dir_all(&self.cfg.state_dir) {
                    return err_resp(format!("failed to create state dir: {e}"));
                }
                let _ = fs::set_permissions(&self.cfg.state_dir, fs::Permissions::from_mode(0o755));
                let probe = self.state_path(".probe");
                if let Err(e) = write_text_atomic(&probe, "ok\n", 0o644) {
                    return err_resp(format!("state dir not writable: {e}"));
                }
                let _ = fs::remove_file(&probe);
                append_evlog(&self.cfg.tmp_dir, "info", "fix", "fixed state directory");
                let mut out = Map::new();
                out.insert("action".to_string(), Value::String("state".to_string()));
                out.insert("id".to_string(), Value::String(id.to_string()));
                out.insert("writable".to_string(), Value::Bool(true));
                ok_resp(out)
            }
            "dnsmasq" | "domains_meta" | "domainblock" => {
                let dom_path = self.state_path("domains.json");
                let mut ddoc = match try_read_json_object_fresh(&dom_path, MAX_DOMAINS_JSON_RW_BYTES)
                {
                    Ok(doc) => doc,
                    Err(e) => return err_resp(e),
                };
                if !ddoc.contains_key("enabled") {
                    ddoc.insert("enabled".to_string(), Value::Bool(true));
                }
                if !ddoc.contains_key("names") {
                    ddoc.insert("names".to_string(), Value::Object(Map::new()));
                }
                if !ddoc.contains_key("allow") {
                    ddoc.insert("allow".to_string(), Value::Object(Map::new()));
                }
                let now = now_unix_secs();
                if let Err(e) = self.render_domain_files_from_doc(&ddoc, now) {
                    return err_resp(e);
                }
                // Safe reload: chmod 0644 + SIGHUP only (NEVER `dnsmasq restart`).
                let sighup_ok = self.feeds_sighup_dnsmasq().await;
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "fix",
                    &format!("fixed {id} via chmod 0644 + SIGHUP"),
                );
                let mut out = Map::new();
                out.insert("action".to_string(), Value::String("dnsmasq".to_string()));
                out.insert("id".to_string(), Value::String(id.to_string()));
                out.insert("chmod".to_string(), Value::String("0644".to_string()));
                out.insert("sighup".to_string(), Value::Bool(sighup_ok));
                ok_resp(out)
            }
            "rulesfile" | "nftset" | "nfthook" => {
                let (mac_n, raw_v4, v4_n, raw_v6, v6_n) = match self.render_rules_file() {
                    Ok(counts) => counts,
                    Err(e) => return err_resp(e),
                };
                if let Err(e) = self.reconcile_nft_table_safe().await {
                    return err_resp(e);
                }
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "fix",
                    &format!("fixed {id}: macs={mac_n} v4={v4_n}(raw={raw_v4}) v6={v6_n}(raw={raw_v6})"),
                );
                let mut out = Map::new();
                out.insert("action".to_string(), Value::String("sync".to_string()));
                out.insert("id".to_string(), Value::String(id.to_string()));
                out.insert("blocked_macs".to_string(), Value::from(mac_n));
                out.insert("blocked_v4".to_string(), Value::from(v4_n));
                out.insert("blocked_v4_raw".to_string(), Value::from(raw_v4));
                out.insert("blocked_v6".to_string(), Value::from(v6_n));
                out.insert("blocked_v6_raw".to_string(), Value::from(raw_v6));
                ok_resp(out)
            }
            "watcher" | "appstats" | "logread" => {
                if !self.cfg.read_only && self.scheduler_running() {
                    // Primary zorad mode: scheduler & logread watcher are supervised in-process;
                    // never invoke retired `/etc/init.d/zora-watch restart`.
                    if id == "appstats" {
                        let _ = self.rpc_qosrefresh().await;
                    }
                    append_evlog(
                        &self.cfg.tmp_dir,
                        "info",
                        "fix",
                        &format!("fixed {id}: managed internally by zorad scheduler"),
                    );
                    let mut out = Map::new();
                    out.insert("action".to_string(), Value::String("managed".to_string()));
                    out.insert("id".to_string(), Value::String(id.to_string()));
                    out.insert("managed_by".to_string(), Value::String("zorad".to_string()));
                    out.insert(
                        "detail".to_string(),
                        Value::String("managed internally by zorad scheduler".to_string()),
                    );
                    ok_resp(out)
                } else {
                    if self.cfg.run_nft_selfcheck && Path::new("/etc/init.d/zora-watch").exists() {
                        let _ = run_cmd_bounded("/etc/init.d/zora-watch", &["restart"], 15).await;
                    }
                    append_evlog(
                        &self.cfg.tmp_dir,
                        "info",
                        "fix",
                        &format!("fixed {id} via zora-watch restart"),
                    );
                    let mut out = Map::new();
                    out.insert("action".to_string(), Value::String("restart".to_string()));
                    out.insert("id".to_string(), Value::String(id.to_string()));
                    ok_resp(out)
                }
            }
            "daemon_timers" => {
                if !self.cfg.read_only && self.scheduler_running() {
                    append_evlog(
                        &self.cfg.tmp_dir,
                        "info",
                        "fix",
                        "fixed daemon_timers: managed internally by zorad tokio schedulers",
                    );
                    let mut out = Map::new();
                    out.insert("action".to_string(), Value::String("managed".to_string()));
                    out.insert("id".to_string(), Value::String(id.to_string()));
                    out.insert("managed_by".to_string(), Value::String("zorad".to_string()));
                    out.insert(
                        "detail".to_string(),
                        Value::String("managed internally by zorad tokio schedulers".to_string()),
                    );
                    ok_resp(out)
                } else {
                    if self.cfg.run_nft_selfcheck && Path::new("/etc/init.d/zora-daemon").exists() {
                        let _ = run_cmd_bounded("/etc/init.d/zora-daemon", &["restart"], 15).await;
                    }
                    append_evlog(
                        &self.cfg.tmp_dir,
                        "info",
                        "fix",
                        "fixed daemon_timers via zora-daemon restart",
                    );
                    let mut out = Map::new();
                    out.insert("action".to_string(), Value::String("restart".to_string()));
                    out.insert("id".to_string(), Value::String(id.to_string()));
                    ok_resp(out)
                }
            }
            "luci_realip" => {
                if self.cfg.run_nft_selfcheck && Path::new("/usr/libexec/zora-realip").exists() {
                    let _ = run_cmd_bounded("lua", &["/usr/libexec/zora-realip"], 10).await;
                    if Path::new("/etc/init.d/uhttpd").exists() {
                        let _ = run_cmd_bounded("/etc/init.d/uhttpd", &["restart"], 15).await;
                    }
                }
                append_evlog(&self.cfg.tmp_dir, "info", "fix", "fixed luci_realip");
                let mut out = Map::new();
                out.insert("action".to_string(), Value::String("realip".to_string()));
                out.insert("id".to_string(), Value::String(id.to_string()));
                ok_resp(out)
            }
            _ => err_resp(format!("no automatic fix for {id}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestEnv {
        root: PathBuf,
        state: PathBuf,
        tmp: PathBuf,
    }

    impl TestEnv {
        fn new(tag: &str) -> Self {
            let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora_write_af_{tag}_{}_{id}",
                std::process::id()
            ));
            let state = root.join("state");
            let tmp = root.join("tmp");
            fs::create_dir_all(&state).unwrap();
            fs::create_dir_all(&tmp).unwrap();
            Self { root, state, tmp }
        }

        async fn dispatcher(&self, read_only: bool) -> ZoraDispatcher {
            let geo_cfg = GeoIpConfig {
                cfg_file: self.state.join("geoip.json"),
                managed_dir: self.state.join("ipdb"),
                dl_status_file: self.tmp.join("zora-geoip-dl.json"),
                v4_candidates: vec![],
                v6_candidates: vec![],
                overlay_path: self.state.clone(),
            };
            let geoip = Arc::new(GeoIpManager::new(geo_cfg));
            let (_tx, rx) = watch::channel(false);
            let ebpf = Arc::new(
                EbpfRuntime::start(
                    EbpfConfig {
                        enabled: false,
                        ..EbpfConfig::default()
                    },
                    rx,
                )
                .await,
            );
            let cfg = ZoraConfig {
                state_dir: self.state.clone(),
                tmp_dir: self.tmp.clone(),
                wal_dir: self.tmp.join(".wal"),
                wal_flush_secs: 120,
                leases_path: self.tmp.join("dhcp.leases"),
                dhcp_uci_path: self.tmp.join("uci").join("dhcp"),
                arp_path: self.tmp.join("arp"),
                conntrack_path: self.tmp.join("nf_conntrack"),
                wg_conf_path: self.state.join("wg0.conf"),
                wg_sb_conf_path: self.state.join("wg-config.json"),
                wg_sock_path: self.tmp.join("wg0.sock"),
                rule_file: self.tmp.join("90-zora-block.nft"),
                watch_pid_file: self.tmp.join("zora-watch.pid"),
                daemon_timers_file: self.tmp.join("zora-daemon.timers"),
                dispatcher_uc_path: self.tmp.join("dispatcher.uc"),
                uci_dir: self.tmp.join("uci"),
                run_nft_selfcheck: false,
                read_only,
            };
            ZoraDispatcher::new(cfg, geoip, ebpf)
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn pb_encode_varint(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let mut b = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            out.push(b);
            if v == 0 {
                break;
            }
        }
    }

    fn pb_encode_bytes(out: &mut Vec<u8>, tag: u64, bytes: &[u8]) {
        pb_encode_varint(out, (tag << 3) | 2);
        pb_encode_varint(out, bytes.len() as u64);
        out.extend_from_slice(bytes);
    }

    fn build_geosite_bytes(entries: &[(&str, &[(u64, &str)])]) -> Vec<u8> {
        let mut root = Vec::new();
        for (code, doms) in entries {
            let mut entry = Vec::new();
            pb_encode_bytes(&mut entry, 1, code.as_bytes());
            for (dtype, dval) in *doms {
                let mut dmsg = Vec::new();
                pb_encode_varint(&mut dmsg, 1 << 3);
                pb_encode_varint(&mut dmsg, *dtype);
                pb_encode_bytes(&mut dmsg, 2, dval.as_bytes());
                pb_encode_bytes(&mut entry, 2, &dmsg);
            }
            pb_encode_bytes(&mut root, 1, &entry);
        }
        root
    }

    #[tokio::test]
    async fn test_read_only_rejects_all_10_write_rpcs() {
        let env = TestEnv::new("readonly");
        let disp = env.dispatcher(true).await;

        let checks = vec![
            disp.rpc_appdel(&json!({"id": 1, "confirm": "yes"})),
            disp.rpc_appseed(),
            disp.rpc_sigadd(&json!({"name": "Custom", "host": "a.example.com"})),
            disp.rpc_sigdel(&json!({"name": "Custom", "idx": 1})),
            disp.rpc_sigrestore(&json!({"name": "Custom"})),
            disp.rpc_feedadd(&json!({"name": "f", "url": "https://example.com/list.txt"})),
            disp.rpc_feeddel(&json!({"id": 1})).await,
            disp.rpc_feedset(&json!({"id": 1, "interval": 3600})),
            disp.rpc_feedrefresh(&json!({"id": 1})).await,
            disp.rpc_fix(&json!({"id": "state"})).await,
        ];
        for r in checks {
            assert_eq!(r["success"], false);
            assert!(
                r["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("--read-only"),
                "expected --read-only error, got {r}"
            );
        }
        assert!(!env.state.join("apps.json").exists());
        assert!(!env.state.join("feeds.json").exists());
    }

    #[tokio::test]
    async fn test_feed_crud_add_set_del_and_validation() {
        let env = TestEnv::new("feed_crud");
        let disp = env.dispatcher(false).await;

        assert_eq!(disp.rpc_feedadd(&json!({}) )["success"], false);
        assert_eq!(
            disp.rpc_feedadd(&json!({
                "url": "https://example.com/list.txt",
                "interval": -5
            }))["success"],
            false
        );

        let added = disp.rpc_feedadd(&json!({
            "name": "Blocklist A",
            "url": "https://example.com/ips.txt",
            "interval": "7200",
            "kind": "ip"
        }));
        assert_eq!(added["success"], true);
        assert_eq!(added["id"], 1);

        let updated = disp.rpc_feedset(&json!({"id": "1", "interval": 3600, "enabled": false}));
        assert_eq!(updated["success"], true);
        assert_eq!(updated["interval"], 3600);
        assert_eq!(updated["enabled"], false);

        assert_eq!(
            disp.rpc_feedset(&json!({"id": 1, "interval": -1}))["success"],
            false
        );
        assert_eq!(
            disp.rpc_feedset(&json!({"id": 999, "interval": 100}))["success"],
            false
        );

        // Seed feed-owned IP + manual IP, verify feeddel prunes only feed-owned entries.
        write_json_atomic(
            &env.state.join("blocked_ips.json"),
            &json!({
                "198.51.100.1": {"since": 1, "source": "feed", "feed": "1"},
                "198.51.100.2": {"since": 2, "source": "manual"}
            }),
            0o644,
        )
        .unwrap();

        let del = disp.rpc_feeddel(&json!({"id": 1})).await;
        assert_eq!(del["success"], true);
        let ips = read_json_object_fresh(&env.state.join("blocked_ips.json"));
        assert!(!ips.contains_key("198.51.100.1"));
        assert!(ips.contains_key("198.51.100.2"));
        assert_eq!(disp.rpc_feeddel(&json!({"id": 1})).await["success"], false);
    }

    #[tokio::test]
    async fn test_feed_ssrf_and_upload_traversal_rejected() {
        let env = TestEnv::new("ssrf");
        let disp = env.dispatcher(false).await;

        for bad_url in [
            "http://127.0.0.1/feed.txt",
            "http://localhost/feed.txt",
            "http://192.168.1.1/feed.txt",
            "http://10.0.0.1/feed.txt",
            "http://172.16.0.5/feed.txt",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/feed.txt",
            "http://2130706433/feed.txt",
            "ftp://example.com/feed.txt",
            "file:///etc/passwd",
            "file:///etc/zora/uploads/../shadow",
            "upload://../passwd",
            "upload://sub/file.txt",
            "upload://..",
            "upload://",
        ] {
            let res = disp.rpc_feedadd(&json!({"name": "bad", "url": bad_url}));
            assert_eq!(
                res["success"], false,
                "expected rejection for '{bad_url}', got {res}"
            );
        }
    }

    #[tokio::test]
    async fn test_feedrefresh_domain_adguard_hosts_and_allowlist_exemption() {
        let env = TestEnv::new("dom_refresh");
        let disp = env.dispatcher(false).await;

        // Persistent manual allowlist entry must always remain exempt.
        write_json_atomic(
            &env.state.join("domains.json"),
            &json!({
                "enabled": true,
                "paused_until": 0,
                "names": {},
                "allow": {
                    "keep.example.com": {"since": 100, "note": "user allow"}
                }
            }),
            0o644,
        )
        .unwrap();

        let uploads = env.state.join("uploads");
        fs::create_dir_all(&uploads).unwrap();
        let feed_body = "\
! AdGuard list comment
# hash comment
0.0.0.0 host-ad.example.org
127.0.0.1 tracker.example.org # inline note
:: v6ad.example.org ## note
||doubleclick.net^
||imp.example.net^$important
||ignored-mod.example.net^$third-party
example.com##.cosmetic-banner
@@||safe.doubleclick.net^
||keep.example.com^
plain.ad.org
";
        fs::write(uploads.join("adguard.txt"), feed_body).unwrap();

        let added = disp.rpc_feedadd(&json!({
            "name": "AdGuard Upload",
            "url": "upload://adguard.txt",
            "kind": "domain"
        }));
        assert_eq!(added["success"], true);
        let fid = added["id"].as_u64().unwrap();

        // Seed stale legacy domainblock.hosts and tmp mirror to verify cleanup.
        let hosts_path = env.state.join("domainblock.hosts");
        let live_hosts_dir = env.tmp.join("hosts");
        fs::create_dir_all(&live_hosts_dir).unwrap();
        let live_hosts = live_hosts_dir.join("zora-domainblock.hosts");
        fs::write(&hosts_path, "0.0.0.0 stale.example\n").unwrap();
        fs::write(&live_hosts, "0.0.0.0 stale.example\n").unwrap();

        let ref_res = disp.rpc_feedrefresh(&json!({"id": fid})).await;
        assert_eq!(ref_res["success"], true, "refresh failed: {ref_res}");
        assert!(ref_res["domains"].as_u64().unwrap() >= 6);

        // Verify permissions are 0644 on canonical domainblock.servers and stale hosts files are removed.
        let servers_path = env.state.join("domainblock.servers");
        let meta_path = env.state.join("domains.meta.json");
        assert!(!hosts_path.exists(), "domainblock.hosts must not be created and stale file must be removed");
        assert!(!live_hosts.exists(), "tmp/hosts/zora-domainblock.hosts mirror must be removed");
        assert_eq!(fs::metadata(&servers_path).unwrap().permissions().mode() & 0o777, 0o644);
        assert_eq!(fs::metadata(&meta_path).unwrap().permissions().mode() & 0o777, 0o644);

        let servers_txt = fs::read_to_string(&servers_path).unwrap();
        assert!(servers_txt.contains("server=/host-ad.example.org/\n"));
        assert!(servers_txt.contains("server=/tracker.example.org/\n"));
        assert!(servers_txt.contains("server=/v6ad.example.org/\n"));
        assert!(servers_txt.contains("server=/imp.example.net/\n"));
        assert!(servers_txt.contains("server=/plain.ad.org/\n"));
        // Persistent allowlist & @@ allowlist exemptions must NEVER be blocked!
        assert!(!servers_txt.contains("keep.example.com"));
        assert!(!servers_txt.contains("safe.doubleclick.net"));
        // Without upstream, parent `doubleclick.net` is skipped to protect child `@@||safe.doubleclick.net^`.
        assert!(!servers_txt.contains("server=/doubleclick.net/\n"));
        // Unsupported $third-party and cosmetic rules are skipped.
        assert!(!servers_txt.contains("ignored-mod.example.net"));
        assert!(!servers_txt.contains("cosmetic-banner"));

        // Anti-truncation / shrink guard test: seed >100 items, then shrink to 2.
        let mut big = String::new();
        for i in 0..120 {
            big.push_str(&format!("||ad{i}.shrinktest.org^\n"));
        }
        fs::write(uploads.join("adguard.txt"), big).unwrap();
        assert_eq!(disp.rpc_feedrefresh(&json!({"id": fid})).await["success"], true);

        fs::write(uploads.join("adguard.txt"), "||ad0.shrinktest.org^\n||ad1.shrinktest.org^\n")
            .unwrap();
        let shrunk = disp.rpc_feedrefresh(&json!({"id": fid})).await;
        assert_eq!(shrunk["success"], false);
        assert!(shrunk["error"].as_str().unwrap_or("").contains("shrank"));
    }

    #[tokio::test]
    async fn test_feedrefresh_domain_accepts_more_than_20k_entries() {
        let env = TestEnv::new("dom_large");
        let disp = env.dispatcher(false).await;

        let uploads = env.state.join("uploads");
        fs::create_dir_all(&uploads).unwrap();
        let mut body = String::with_capacity(20_500 * 32);
        for i in 0..20_500u32 {
            body.push_str(&format!("||d{i}.large-domain-feed.test^\n"));
        }
        fs::write(uploads.join("large-domains.txt"), body).unwrap();

        let added = disp.rpc_feedadd(&json!({
            "name": "Large Domain Feed",
            "url": "upload://large-domains.txt",
            "kind": "domain"
        }));
        assert_eq!(added["success"], true, "feedadd failed: {added}");
        let fid = added["id"].as_u64().unwrap();

        let res = disp.rpc_feedrefresh(&json!({"id": fid})).await;
        assert_eq!(res["success"], true, "large domain refresh failed: {res}");
        assert_eq!(res["domains"].as_u64().unwrap(), 20_500);
        assert_eq!(res["truncated"], false);
        assert_eq!(res["cap"].as_u64().unwrap(), MAX_DOMAIN_FEED_ITEMS as u64);

        let ddoc = read_json_object_fresh(&env.state.join("domains.json"));
        let names = ddoc
            .get("names")
            .and_then(|v| v.as_object())
            .expect("domains.json names object");
        assert_eq!(names.len(), 20_500);
        assert!(names.contains_key("d0.large-domain-feed.test"));
        assert!(names.contains_key("d20499.large-domain-feed.test"));
    }

    #[tokio::test]
    async fn test_feedrefresh_ip_respects_trusted_proxies_and_private_filter() {
        let env = TestEnv::new("ip_refresh");
        let disp = env.dispatcher(false).await;

        write_json_atomic(
            &env.state.join("trusted_proxies.json"),
            &json!({
                "198.51.100.10": true,
                "203.0.113.0/24": "true"
            }),
            0o644,
        )
        .unwrap();

        let uploads = env.state.join("uploads");
        fs::create_dir_all(&uploads).unwrap();
        let ip_list = "\
# Public bad actors
198.51.100.55
198.51.100.10
198.51.100.0/24
203.0.113.42
192.0.2.77
# Private / reserved must be skipped
10.0.0.1
192.168.1.1
127.0.0.1
0.0.0.0/0
";
        fs::write(uploads.join("ips.txt"), ip_list).unwrap();

        let fid = disp
            .rpc_feedadd(&json!({
                "name": "Bad IPs",
                "url": "upload://ips.txt",
                "kind": "ip"
            }))["id"]
            .as_u64()
            .unwrap();

        let res = disp.rpc_feedrefresh(&json!({"id": fid})).await;
        assert_eq!(res["success"], true, "ip refresh failed: {res}");
        assert_eq!(res["added"], 2);

        let blocked = read_json_object_fresh(&env.state.join("blocked_ips.json"));
        assert!(blocked.contains_key("198.51.100.55"));
        assert!(blocked.contains_key("192.0.2.77"));
        // Trusted proxies and overlapping CIDRs must NEVER be blocked!
        assert!(!blocked.contains_key("198.51.100.10"));
        assert!(!blocked.contains_key("198.51.100.0/24"));
        assert!(!blocked.contains_key("203.0.113.42"));
        // Private / reserved must NEVER be blocked!
        assert!(!blocked.contains_key("10.0.0.1"));
        assert!(!blocked.contains_key("192.168.1.1"));
        assert!(!blocked.contains_key("0.0.0.0/0"));
    }

    #[tokio::test]
    async fn test_feedrefresh_app_urlpack_and_geosite() {
        let env = TestEnv::new("app_packs");
        let disp = env.dispatcher(false).await;
        let uploads = env.state.join("uploads");
        fs::create_dir_all(&uploads).unwrap();

        // 1. urlpack (TSV format)
        let tsv = "\
[cats]
1\t视频
2\t游戏
[urls]
alpha.example.tv\tAlphaStream\t1
beta.example.tv\tAlphaStream\t1
game.example.gg\tBetaGame\t2
";
        fs::write(uploads.join("pack.urlpack"), tsv).unwrap();
        let f_up = disp
            .rpc_feedadd(&json!({"name": "Pack", "url": "upload://pack.urlpack", "kind": "urlpack"}))
            ["id"]
            .as_u64()
            .unwrap();
        let r_up = disp.rpc_feedrefresh(&json!({"id": f_up})).await;
        assert_eq!(r_up["success"], true, "urlpack failed: {r_up}");
        assert_eq!(r_up["added"], 2);

        // 2. geosite (protobuf format)
        let pb = build_geosite_bytes(&[
            ("geosite-custom", &[(2, "geo.example.com"), (3, "api.geo.example.com")]),
            ("geolocation-!cn", &[(2, "routing-only.example.com")]),
        ]);
        // Pad with a harmless entry if needed so len >= 32 (already > 32 bytes).
        assert!(pb.len() >= 32);
        fs::write(uploads.join("geosite.dat"), pb).unwrap();
        let f_gs = disp
            .rpc_feedadd(&json!({"name": "GeoSite", "url": "upload://geosite.dat", "kind": "geosite"}))
            ["id"]
            .as_u64()
            .unwrap();
        let r_gs = disp.rpc_feedrefresh(&json!({"id": f_gs})).await;
        assert_eq!(r_gs["success"], true, "geosite failed: {r_gs}");
        assert_eq!(r_gs["added"], 1);
        assert_eq!(r_gs["skipped"], 1);

        // 3. app domain list
        fs::write(uploads.join("single.txt"), "domain:single.example.io\nfull:cdn.single.example.io\n")
            .unwrap();
        let f_app = disp
            .rpc_feedadd(&json!({"name": "SingleApp", "url": "upload://single.txt", "kind": "app", "cls": "dev"}))
            ["id"]
            .as_u64()
            .unwrap();
        let r_app = disp.rpc_feedrefresh(&json!({"id": f_app})).await;
        assert_eq!(r_app["success"], true);
        assert_eq!(r_app["total"], 2);
    }

    #[tokio::test]
    async fn test_sigadd_sigdel_sigrestore_and_bare_port_rejection() {
        let env = TestEnv::new("sigs");
        let disp = env.dispatcher(false).await;

        assert_eq!(disp.rpc_appseed()["success"], true);

        // Bare port-only guessing on non-game app must be rejected.
        assert_eq!(
            disp.rpc_sigadd(&json!({"name": "RandomApp", "proto": "tcp", "dport": "8000"}))["success"],
            false
        );
        // Port 443 even on game app must be rejected without host/IP.
        assert_eq!(
            disp.rpc_sigadd(&json!({"name": "Steam", "proto": "tcp", "dport": "443"}))["success"],
            false
        );
        // Game UDP port range is accepted.
        assert_eq!(
            disp.rpc_sigadd(&json!({"name": "Steam", "proto": "udp", "dport": "27015-27030"}))["success"],
            true
        );

        // Custom app creation with IP promoted from host field.
        let r_add = disp.rpc_sigadd(&json!({"name": "MyPrivateApp", "host": "198.51.100.7"}));
        assert_eq!(r_add["success"], true);
        assert_eq!(r_add["created"], true);
        let app_ips = read_json_object_fresh(&env.state.join("app_ips.json"));
        assert!(app_ips["MyPrivateApp"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "198.51.100.7"));

        // Deleting a built-in sig on a curated app records an exclusion; sigrestore restores it.
        let before = disp.rpc_siglist(&json!({"name": "GitHub"}));
        let before_cnt = before["sigs"].as_array().unwrap().len();
        let del = disp.rpc_sigdel(&json!({"name": "GitHub", "idx": 1}));
        assert_eq!(del["success"], true);
        assert_eq!(del["count"], before_cnt - 1);
        assert_eq!(del["excluded_count"], 1);

        let rest = disp.rpc_sigrestore(&json!({"name": "GitHub"}));
        assert_eq!(rest["success"], true);
        assert_eq!(rest["count"], before_cnt);
        assert_eq!(rest["excluded"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn test_appseed_preserves_custom_and_appdel_confirm_protection() {
        let env = TestEnv::new("seed_del");
        let disp = env.dispatcher(false).await;

        let created = disp.rpc_sigadd(&json!({"name": "UserCustomApp", "host": "my.custom.dev"}));
        assert_eq!(created["success"], true);

        let seeded = disp.rpc_appseed();
        assert_eq!(seeded["success"], true);
        assert_eq!(seeded["seeded"], APP_PRESETS.len());
        assert_eq!(seeded["preset_ver"], PRESET_VER);

        // Custom app survived appseed.
        let list = disp.rpc_applist();
        let apps = list["apps"].as_array().unwrap();
        let custom = apps.iter().find(|a| a["name"] == "UserCustomApp").unwrap();
        let custom_id = custom["id"].as_u64().unwrap();
        let builtin = apps.iter().find(|a| a["name"] == "GitHub").unwrap();
        let builtin_id = builtin["id"].as_u64().unwrap();

        // Missing confirm rejected.
        assert_eq!(disp.rpc_appdel(&json!({"id": custom_id}))["success"], false);
        // Built-in curated app cannot be deleted even with confirm=yes.
        assert_eq!(
            disp.rpc_appdel(&json!({"id": builtin_id, "confirm": "yes"}))["success"],
            false
        );

        // Seed app_qos.json & appstats.json references and verify cascading cleanup on appdel.
        write_json_atomic(
            &env.state.join("app_qos.json"),
            &json!({"seq": 1, "rules": [{"id": 1, "app": "UserCustomApp", "dscp": "cs1"}]}),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &env.state.join("appstats.json"),
            &json!({"day": "2026-12-28", "apps": {"UserCustomApp": 1234, "GitHub": 999}}),
            0o644,
        )
        .unwrap();

        let del = disp.rpc_appdel(&json!({"id": custom_id, "confirm": true}));
        assert_eq!(del["success"], true);

        let q = read_json_object_fresh(&env.state.join("app_qos.json"));
        assert_eq!(q["rules"].as_array().unwrap().len(), 0);
        let st_val: Value = serde_json::from_value(Value::Object(
            read_json_object_fresh(&env.state.join("appstats.json")),
        ))
        .unwrap();
        let ledger: crate::app_ledger::AppLedgerDoc =
            serde_json::from_value(st_val).unwrap();
        let day = &ledger.days["2026-12-28"];
        let apps = day.app_rows();
        assert!(!apps.contains_key("UserCustomApp"));
        assert_eq!(apps["GitHub"].b, 999);
    }

    #[tokio::test]
    async fn test_fix_remediations_safe_no_restart() {
        let env = TestEnv::new("fix");
        let disp = env.dispatcher(false).await;

        let f_state = disp.rpc_fix(&json!({"id": "state"})).await;
        assert_eq!(f_state["success"], true);
        assert_eq!(f_state["writable"], true);

        write_json_atomic(
            &env.state.join("blocked.json"),
            &json!({"aa:bb:cc:dd:ee:ff": {"since": 10}}),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &env.state.join("blocked_ips.json"),
            &json!({"198.51.100.99": {"since": 10, "source": "manual"}}),
            0o644,
        )
        .unwrap();

        let f_rules = disp.rpc_fix(&json!({"id": "rulesfile"})).await;
        assert_eq!(f_rules["success"], true);
        assert_eq!(f_rules["blocked_macs"], 1);
        assert_eq!(f_rules["blocked_v4"], 1);
        let nft_txt = fs::read_to_string(env.tmp.join("90-zora-block.nft")).unwrap();
        assert!(nft_txt.contains("table inet zora_block"));
        assert!(nft_txt.contains("zora:aa:bb:cc:dd:ee:ff"));
        assert!(nft_txt.contains("198.51.100.99"));

        let f_dns = disp.rpc_fix(&json!({"id": "dnsmasq"})).await;
        assert_eq!(f_dns["success"], true);
        assert_eq!(f_dns["chmod"], "0644");
        assert!(!env.state.join("domainblock.hosts").exists());
        assert_eq!(
            fs::metadata(env.state.join("domainblock.servers"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o644
        );

        let f_bad = disp.rpc_fix(&json!({"id": "unknown_check"})).await;
        assert_eq!(f_bad["success"], false);

        // Primary zorad mode: watcher/logread/appstats/daemon_timers return managed-by-zorad
        // without invoking retired `/etc/init.d/zora-watch restart`.
        disp.scheduler_running.store(true, Ordering::Release);
        for id in ["watcher", "logread", "appstats", "daemon_timers"] {
            let res = disp.rpc_fix(&json!({"id": id})).await;
            assert_eq!(res["success"], true, "fix({id}) failed: {res}");
            assert_eq!(res["action"], "managed");
            assert_eq!(res["managed_by"], "zorad");
        }
        disp.scheduler_running.store(false, Ordering::Release);
        let legacy = disp.rpc_fix(&json!({"id": "watcher"})).await;
        assert_eq!(legacy["success"], true);
        assert_eq!(legacy["action"], "restart");
    }

    #[tokio::test]
    async fn test_sigadd_rejects_malformed_and_injected_hosts() {
        let env = TestEnv::new("sig_host_m11");
        let disp = env.dispatcher(false).await;

        for bad_host in [
            "evil.com\"\\;{}|x",
            "a.b\\",
            "a.b'c",
            "a.b$c",
            "a.b`id`",
            "a..b.com",
            ".leading.com",
            "trailing.com.",
            "-bad.example.com",
            "bad-.example.com",
            "*.",
            "*..example.com",
            "a.b c.com",
            "a.b\nc.com",
        ] {
            let res = disp.rpc_sigadd(&json!({"name": "InjectTest", "host": bad_host}));
            assert_eq!(
                res["success"], false,
                "sigadd must reject malformed host '{bad_host}', got {res}"
            );
        }

        // Valid dotted, wildcard, and underscore DNS hosts must still succeed.
        for ok_host in ["*.example.com", "_dmarc.example.com", "sub-1.example.org"] {
            let res = disp.rpc_sigadd(&json!({"name": "ValidHostApp", "host": ok_host}));
            assert_eq!(
                res["success"], true,
                "sigadd must accept valid host '{ok_host}', got {res}"
            );
        }
    }

    #[tokio::test]
    async fn test_feedrefresh_exempts_ipv6_covering_cidr_and_rejects_upload_symlink() {
        let env = TestEnv::new("v6_trusted_symlink");
        let disp = env.dispatcher(false).await;

        write_json_atomic(
            &env.state.join("trusted_proxies.json"),
            &json!({
                "2001:db8::1": {"note": "ipv6 proxy"},
                "198.51.100.1": 1
            }),
            0o644,
        )
        .unwrap();

        let uploads = env.state.join("uploads");
        fs::create_dir_all(&uploads).unwrap();
        let ip_list = "\
2001:db8::/32
2001:db9::1
198.51.100.0/24
192.0.2.88
";
        fs::write(uploads.join("v6.txt"), ip_list).unwrap();

        let fid = disp
            .rpc_feedadd(&json!({
                "name": "Mixed V6 Feed",
                "url": "upload://v6.txt",
                "kind": "ip"
            }))["id"]
            .as_u64()
            .unwrap();

        let res = disp.rpc_feedrefresh(&json!({"id": fid})).await;
        assert_eq!(res["success"], true, "v6 feed refresh failed: {res}");

        let blocked = read_json_object_fresh(&env.state.join("blocked_ips.json"));
        // Covering IPv6 & IPv4 CIDRs overlapping trusted proxies must NEVER be blocked.
        assert!(!blocked.contains_key("2001:db8::/32"));
        assert!(!blocked.contains_key("198.51.100.0/24"));
        // Non-overlapping public addresses are blocked as expected.
        assert!(blocked.contains_key("2001:db9::1"));
        assert!(blocked.contains_key("192.0.2.88"));

        // Symlink inside uploads/ must be rejected on feedrefresh and never unlinked on feeddel.
        #[cfg(unix)]
        {
            let outside = env.tmp.join("secret-outside.txt");
            fs::write(&outside, "192.0.2.99\n").unwrap();
            let link = uploads.join("sym.txt");
            std::os::unix::fs::symlink(&outside, &link).unwrap();

            // Register feed pointing at uploads/sym.txt directly in feeds.json to test refresh & del.
            let feeds_path = env.state.join("feeds.json");
            let mut fdoc = read_json_object_fresh(&feeds_path);
            let mut feeds = fdoc
                .remove("feeds")
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            feeds.push(json!({
                "id": 99,
                "name": "SymlinkFeed",
                "url": "upload://sym.txt",
                "kind": "ip",
                "enabled": true,
                "interval": 3600
            }));
            fdoc.insert("feeds".to_string(), Value::Array(feeds));
            write_json_atomic(&feeds_path, &Value::Object(fdoc), 0o644).unwrap();

            let r_sym = disp.rpc_feedrefresh(&json!({"id": 99})).await;
            assert_eq!(r_sym["success"], false, "symlink upload must fail refresh");

            let r_del = disp.rpc_feeddel(&json!({"id": 99})).await;
            assert_eq!(r_del["success"], true);
            assert!(outside.exists(), "symlink target must remain intact");
            assert!(
                fs::symlink_metadata(&link).is_ok(),
                "symlink itself must not be unlinked by feeddel"
            );
        }
    }

    #[tokio::test]
    async fn test_corrupt_domains_json_fails_closed_and_ip_feed_reconciles_zora_block() {
        let env = TestEnv::new("fail_closed_and_reconcile");
        let disp = env.dispatcher(false).await;

        // 1. [A4-01] Corrupt domains.json must fail closed without overwriting the file.
        let dom_path = env.state.join("domains.json");
        let corrupt = "{not valid json";
        fs::write(&dom_path, corrupt).unwrap();

        let uploads = env.state.join("uploads");
        fs::create_dir_all(&uploads).unwrap();
        fs::write(uploads.join("dom.txt"), "||ads.example.test^\n").unwrap();

        let dom_fid = disp
            .rpc_feedadd(&json!({
                "name": "DomFeed",
                "url": "upload://dom.txt",
                "kind": "domain"
            }))["id"]
            .as_u64()
            .unwrap();

        let r_ref = disp.rpc_feedrefresh(&json!({"id": dom_fid})).await;
        assert_eq!(r_ref["success"], false);
        assert_eq!(fs::read_to_string(&dom_path).unwrap(), corrupt);

        let r_del = disp.rpc_feeddel(&json!({"id": dom_fid})).await;
        assert_eq!(r_del["success"], false);
        assert_eq!(fs::read_to_string(&dom_path).unwrap(), corrupt);

        let r_fix = disp.rpc_fix(&json!({"id": "dnsmasq"})).await;
        assert_eq!(r_fix["success"], false);
        assert_eq!(fs::read_to_string(&dom_path).unwrap(), corrupt);

        // Clean up corrupt domains.json before IP feed reconcile check.
        fs::remove_file(&dom_path).unwrap();

        // 2. [A1-07] IP feed refresh and delete reconcile standalone 90-zora-block.nft atomically.
        fs::write(uploads.join("ip_reconcile.txt"), "198.51.100.1\n198.51.100.2\n").unwrap();
        let ip_fid = disp
            .rpc_feedadd(&json!({
                "name": "IpFeed",
                "url": "upload://ip_reconcile.txt",
                "kind": "ip"
            }))["id"]
            .as_u64()
            .unwrap();

        let rule_file = env.tmp.join("90-zora-block.nft");
        let r_ip_ref = disp.rpc_feedrefresh(&json!({"id": ip_fid})).await;
        assert_eq!(r_ip_ref["success"], true, "ip refresh failed: {r_ip_ref}");
        assert!(rule_file.exists(), "reconcile_zora_block should write 90-zora-block.nft");
        let nft_txt = fs::read_to_string(&rule_file).unwrap();
        assert!(nft_txt.contains("table inet zora_block"));
        assert!(nft_txt.contains("198.51.100.1, 198.51.100.2"));

        let r_ip_del = disp.rpc_feeddel(&json!({"id": ip_fid})).await;
        assert_eq!(r_ip_del["success"], true, "ip feeddel failed: {r_ip_del}");
        assert!(
            !rule_file.exists(),
            "reconcile_zora_block should remove 90-zora-block.nft when all blocks are cleared"
        );
    }
    #[tokio::test]
    async fn test_appseed_rename_and_appdel_sync_history_db_no_ghost_resurrection() {
        let env = TestEnv::new("db_app_lifecycle");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let mac = "aa:bb:cc:dd:ee:01";
        let row = |b: u64| json!({ "b": b, "u": b / 10, "d": b - b / 10, "dd": b - b / 10, "du": b / 10, "pd": 0, "pu": 0, "m": 1 });
        write_json_atomic(
            &env.state.join("apps.json"),
            &json!({
                "seq": 2,
                "apps": [
                    { "id": 1, "name": "GhostCustom", "class": "other", "sigs": [{ "host": "ghost.example" }] },
                    { "id": 2, "name": "wechat", "class": "social", "sigs": [{ "host": "wechat.com" }] }
                ]
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &env.state.join("appstats.json"),
            &json!({
                "v": 2, "day": today, "updated": now,
                "days": {
                    today.clone(): {
                        "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                        "hours": {
                            "09": { mac: {
                                "GhostCustom": row(700),
                                "wechat": row(1000),
                                "微信": row(2000)
                            } }
                        },
                        "lasts": { mac: { "GhostCustom": now, "wechat": now, "微信": now } }
                    }
                },
                "proxy": {}, "node": {}, "ph": {}, "pdays": {},
                "_min": { "key": "", "k": 0, "devs": {} }
            }),
            0o644,
        )
        .unwrap();

        let disp = env.dispatcher(false).await;
        // Import created history.db with all three rows (wechat + 微信 collision).
        assert!(env.state.join("history.db").exists());

        // appseed renames custom alias "wechat" -> preset "微信", merging old+new in RAM/JSON/DB.
        assert_eq!(disp.rpc_appseed()["success"], true);
        let app_res = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(app_res["total_bytes"], json!(3700));
        let app_names: Vec<&str> = app_res["apps"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|a| a["name"].as_str())
            .collect();
        assert!(!app_names.contains(&"wechat"), "old rename must not resurrect from DB");
        let wechat = app_res["apps"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["name"] == "微信")
            .unwrap();
        assert_eq!(wechat["bytes"], json!(3000));
        let dev_res = disp.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}));
        assert_eq!(dev_res["total_bytes"], json!(3700));
        assert!(!dev_res["apps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["name"] == "wechat"));
        let sum_apps: u64 = app_res["apps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["bytes"].as_u64().unwrap())
            .sum();
        let sum_dev: u64 = app_res["dev"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d["bytes"].as_u64().unwrap())
            .sum();
        assert_eq!(sum_apps, 3700);
        assert_eq!(sum_dev, sum_apps);

        // appdel removes GhostCustom from RAM/JSON/DB; no resurrection on reads or after checkpoint.
        let del = disp.rpc_appdel(&json!({"name": "GhostCustom", "confirm": "yes"}));
        assert_eq!(del["success"], true);
        let after_del = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(after_del["total_bytes"], json!(3000));
        assert!(!after_del["apps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["name"] == "GhostCustom"));
        let dev_del = disp.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}));
        assert_eq!(dev_del["total_bytes"], json!(3000));

        disp.flush_history_db(now, true);
        let after_ckpt = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(after_ckpt["total_bytes"], json!(3000));
        assert!(!after_ckpt["apps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["name"] == "GhostCustom"));
        let dev_ckpt = disp.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}));
        assert_eq!(dev_ckpt["total_bytes"], json!(3000));
        {
            let guard = disp.history_db.lock().unwrap();
            let db = guard.as_ref().unwrap();
            let db_ledger = db.load_app_ledger_range(Some(&today), Some(&today));
            let day = &db_ledger.days[&today];
            let apps = day.app_rows();
            assert!(!apps.contains_key("wechat"));
            assert!(!apps.contains_key("GhostCustom"));
            assert_eq!(apps["微信"].b, 3000);
            assert!(!day.lasts[mac].contains_key("GhostCustom"));
        }
    }

}
