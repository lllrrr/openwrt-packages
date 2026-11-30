module("luci.controller.kiri", package.seeall)

function index()
	if not nixio.fs.access("/usr/bin/kiri") then
		return
	end

	local page = entry({"admin", "kiri"}, alias("admin", "kiri", "containers"), _("Kiri"), 25)
	page.dependent = false

	entry({"admin", "kiri", "containers"}, template("kiri/containers"), _("容器"), 10).leaf = true
	entry({"admin", "kiri", "images"}, template("kiri/images"), _("镜像"), 20).leaf = true
	entry({"admin", "kiri", "engine"}, template("kiri/engine"), _("引擎"), 30).leaf = true
	entry({"admin", "kiri", "logs"}, template("kiri/logs"), nil, 40).leaf = true

	entry({"admin", "kiri", "action"}, call("action")).leaf = true
end

function action()
	local m = require "luci.model.kiri"
	local act = luci.http.formvalue("action")

	luci.http.prepare_content("application/json")

	if act == "update-status" then
		luci.http.write_json(m.update_status())
		return
	end

	if act == "update-check" or act == "update-apply" then
		local ok, msg = m.update_start(act == "update-apply" and "apply" or "check")
		luci.http.write_json({ ok = ok and true or false, msg = msg or "" })
		return
	end

	local form = {
		action  = act,
		target  = luci.http.formvalue("target"),
		image   = luci.http.formvalue("image"),
		name    = luci.http.formvalue("name"),
		ports   = luci.http.formvalue("ports"),
		command = luci.http.formvalue("command"),
		restart = luci.http.formvalue("restart"),
	}

	local ok, msg = m.perform(form)
	luci.http.write_json({ ok = ok and true or false, msg = msg or "" })
end
