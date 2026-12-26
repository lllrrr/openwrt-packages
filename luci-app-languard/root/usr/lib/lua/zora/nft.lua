-- zora/nft.lua — 内核侧的唯一写入口 (独立表 table inet zora_block，不干扰 fw4)

local sys = require "luci.sys"
local fs = require "nixio.fs"
local util = require "zora.util"

local M, TABLE = {}, "zora_block"
local rule_file = "/usr/share/nftables.d/ruleset-post/90-zora-block.nft"
local load_ips

function M.setup(opts)
	if opts.rule_file and opts.rule_file ~= "" then rule_file = opts.rule_file end
	load_ips = opts.load_ips
end

function M.chunk(setname, verb, list)
	if #list == 0 then return end
	local i = 1
	while i <= #list do
		local j, part = math.min(i + 1999, #list), {}
		for k = i, j do part[#part + 1] = list[k] end
		local rc = sys.call(string.format("nft %s element inet %s %s { %s } 2>/dev/null",
			verb, TABLE, setname, table.concat(part, ", ")))
		if rc ~= 0 then
			for _, one in ipairs(part) do
				sys.call(string.format("nft %s element inet %s %s { %s } 2>/dev/null", verb, TABLE, setname, one))
			end
		end
		i = j + 1
	end
end

function M.set_exists(name)
	return sys.call("nft list set inet " .. TABLE .. " " .. name .. " >/dev/null 2>&1") == 0
end

-- 只重写集合内容,不动规则集:集合对象、链和别的防火墙规则都保持原样
function M.rebuild_sets()
	local ips, v4, v6 = load_ips(), {}, {}
	for ip in pairs(ips) do
		if ip:find(":", 1, true) then v6[#v6 + 1] = ip else v4[#v4 + 1] = ip end
	end
	sys.call("nft flush set inet " .. TABLE .. " blocked_ip4 2>/dev/null")
	sys.call("nft flush set inet " .. TABLE .. " blocked_ip6 2>/dev/null")
	M.chunk("blocked_ip4", "add", v4)
	M.chunk("blocked_ip6", "add", v6)
	return #v4 + #v6
end

function M.unload()
	-- 删除独立封禁表,并顺带清理早期残留于 inet fw4 的旧对象
	local cmds = { "nft delete table inet " .. TABLE .. " >/dev/null 2>&1" }
	for _, c in ipairs({ "chain inet fw4 user_ip_input", "chain inet fw4 user_ip_forward",
		"chain inet fw4 user_pre_input", "chain inet fw4 user_pre_forward", "chain inet fw4 user_port_forward",
		"set inet fw4 blocked_ip4", "set inet fw4 blocked_ip6" }) do
		cmds[#cmds + 1] = "nft delete " .. c .. " >/dev/null 2>&1"
	end
	sys.call(table.concat(cmds, "; "))
end

function M.set_element_live(ip, add)
	local setname = ip:find(":", 1, true) and "blocked_ip6" or "blocked_ip4"
	return sys.call(string.format("nft %s element inet %s %s { %s } 2>/dev/null",
		add and "add" or "delete", TABLE, setname, ip)) == 0
end

function M.reload_firewall()
	-- 先执行 nft -c -f 干跑校验语法,失败绝不卸载正在运行的 zora_block 表
	if not rule_file or rule_file == "" then return false end
	if not fs.stat(rule_file) then M.unload(); return true end
	local qf = util.shq(rule_file)
	if sys.call("nft -c -f " .. qf .. " >/dev/null 2>&1") ~= 0 then return false end
	if sys.call("nft -f " .. qf .. " >/dev/null 2>&1") == 0 then return true end
	M.unload()
	return sys.call("nft -f " .. qf .. " >/dev/null 2>&1") == 0
end

return M
