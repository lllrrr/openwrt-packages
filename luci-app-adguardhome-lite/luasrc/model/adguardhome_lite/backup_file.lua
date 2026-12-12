-- AdGuard Home 配置文件的滚动备份。
-- 每次覆盖 /etc/AdGuardHome.yaml 前调用 rotate：旧内容留一份带时间戳的副本
-- （configpath.bak-YYYYmmddHHMMSS），并同步刷新 configpath.bak 供脚本回滚。
-- 时间戳前缀与 update_core.sh、dashboard.lua 的 legacy_config_risk 保持一致。

local M = {}

-- 保留的带时间戳备份份数（不含 .bak 本身）
M.KEEP = 5

local function dir_and_base(path)
    return path:match("^(.*)/([^/]+)$")
end

-- 删除多余的旧备份，只留最近 keep 份；按文件名倒序即按时间倒序
local function prune(fs, dir, base, keep)
    local prefix = base .. ".bak-"
    local names = {}
    local ok, iter = pcall(fs.dir, dir)
    if not ok or not iter then
        return
    end
    for entry in iter do
        if entry:sub(1, #prefix) == prefix then
            names[#names + 1] = entry
        end
    end
    table.sort(names, function(a, b) return a > b end)
    for i = keep + 1, #names do
        fs.remove(dir .. "/" .. names[i])
    end
end

-- 配置文件里有面板密码哈希，备份同样只给 root 读
local function write_private(fs, path, data)
    fs.writefile(path, data)
    fs.chmod(path, "600")
end

-- 备份旧内容；old 为空表示文件原本不存在，此时不产生备份
function M.rotate(fs, path, old, keep)
    if not old or old == "" then
        return false
    end
    write_private(fs, path .. ".bak", old)

    local stamp = os.date("%Y%m%d%H%M%S")
    write_private(fs, path .. ".bak-" .. stamp, old)

    local dir, base = dir_and_base(path)
    if dir then
        prune(fs, dir, base, keep or M.KEEP)
    end
    return true
end

return M
