/* SPDX-License-Identifier: MIT */
/*
 * sched.c - In-process periodic task scheduler
 *
 * 当前只承担两类周期任务（两者都可以安全重复执行）：
 *   1. ddns-sync      : 周期取自 lumen.config.ddns_interval（分钟，1..59）
 *   2. acme-renew-all : 每 24 小时检查一次，未到期的证书由子命令内部跳过
 *
 * 设计要点：
 *   - 计时用 CLOCK_MONOTONIC 累减，不受 NTP 校时 / 手动改时间影响；
 *   - 到点后 fork 子进程并 exec /usr/sbin/lumend 子命令，绝不在主循环里同步阻塞；
 *   - 子进程继承 lumen-ctl 同一把 flock（ddns.lock / acme.lock），
 *     与界面上的手动操作互斥，重复触发时自动放弃；
 *   - 任务幂等，因此进程重启后重新计时即可，不需要持久化「上次执行时间」；
 *     ACME 周期为 24 小时且启动后会先补跑一次，重启不会漏掉续期。
 */
#include "lumend.h"
#include "sched.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <signal.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <uci.h>

#define SCHED_LUMEND_PATH   "/usr/sbin/lumend"
#define SCHED_DDNS_LOCK     "/var/run/lumen/ddns.lock"
#define SCHED_ACME_LOCK     "/var/run/lumen/acme.lock"

#define SCHED_DDNS_MIN_DEF  5
#define SCHED_DDNS_MIN_MIN  1
#define SCHED_DDNS_MIN_MAX  59

#define SCHED_ACME_DELAY    90                 /* 启动后先补一次续期检查 */
#define SCHED_ACME_PERIOD   (24 * 3600)

typedef struct {
	const char *name;
	const char *lock_path;
	int argc;
	char *argv[3];          /* 传给 lumend 的子命令（不含 argv[0]） */
	bool enabled;
	long interval;          /* 周期秒数 */
	long remaining;         /* 距离下次执行还剩多少秒 */
} sched_task_t;

static sched_task_t g_tasks[] = {
	{
		.name = "ddns-sync",
		.lock_path = SCHED_DDNS_LOCK,
		.argc = 1,
		.argv = { "ddns-sync", NULL, NULL },
		.enabled = true,
		.interval = SCHED_DDNS_MIN_DEF * 60,
		.remaining = SCHED_DDNS_MIN_DEF * 60,
	},
	{
		.name = "acme-renew-all",
		.lock_path = SCHED_ACME_LOCK,
		.argc = 2,
		.argv = { "acme-renew-all", "--cron", NULL },
		.enabled = true,
		.interval = SCHED_ACME_PERIOD,
		.remaining = SCHED_ACME_DELAY,
	},
};

#define SCHED_TASK_COUNT (sizeof(g_tasks) / sizeof(g_tasks[0]))

static bool g_sched_ready;
static long g_sched_last;

static long sched_mono_sec(void)
{
	struct timespec ts;
	if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
		return (long)time(NULL);
	return (long)ts.tv_sec;
}

/* 从 uci 读取周期配置；读不到时保持默认值 */
static void sched_load_config(void)
{
	int interval = SCHED_DDNS_MIN_DEF;
	bool auto_renew = true;

	struct uci_context *ctx = uci_alloc_context();
	struct uci_package *pkg = NULL;

	if (ctx && uci_load(ctx, "lumen", &pkg) == UCI_OK && pkg) {
		struct uci_section *ms = uci_lookup_section(ctx, pkg, "config");
		if (ms) {
			const char *v = uci_lookup_option_string(ctx, ms, "ddns_interval");
			if (v && v[0]) {
				int n = atoi(v);
				if (n >= SCHED_DDNS_MIN_MIN && n <= SCHED_DDNS_MIN_MAX)
					interval = n;
			}
			const char *ar = uci_lookup_option_string(ctx, ms, "acme_auto_renew");
			if (ar && ar[0])
				auto_renew = !(strcmp(ar, "0") == 0 || strcasecmp(ar, "false") == 0);
		}
	}
	if (ctx)
		uci_free_context(ctx);

	g_tasks[0].interval = (long)interval * 60;
	g_tasks[1].enabled = auto_renew;

	if (g_tasks[0].remaining > g_tasks[0].interval)
		g_tasks[0].remaining = g_tasks[0].interval;
}

/* fork 子进程执行任务；子进程持有 flock 直到命令结束，与 lumen-ctl 互斥 */
static void sched_spawn(const sched_task_t *t)
{
	pid_t pid = fork();
	if (pid < 0) {
		lumen_log("ERR", "scheduler: fork failed for %s: %s", t->name, strerror(errno));
		return;
	}
	if (pid > 0) {
		lumen_log("INFO", "scheduler: triggered %s (pid %d)", t->name, (int)pid);
		return;
	}

	/* ---- 子进程 ---- */
	setsid();

	int devnull = open("/dev/null", O_RDWR);
	if (devnull >= 0) {
		dup2(devnull, STDIN_FILENO);
		dup2(devnull, STDOUT_FILENO);
		dup2(devnull, STDERR_FILENO);
		if (devnull > STDERR_FILENO)
			close(devnull);
	}

	/* 不设置 CLOEXEC：锁随 exec 传给 lumend 子命令，命令退出时自动释放 */
	int lockfd = open(t->lock_path, O_RDWR | O_CREAT, 0600);
	if (lockfd >= 0 && flock(lockfd, LOCK_EX | LOCK_NB) != 0)
		_exit(0);       /* 已有实例在跑，放弃本次触发 */

	char *argv[8];
	int idx = 0;
	argv[idx++] = (char *)"lumend";
	for (int i = 0; i < t->argc && i < 3; i++)
		argv[idx++] = t->argv[i];
	argv[idx] = NULL;

	execv(SCHED_LUMEND_PATH, argv);
	_exit(127);
}

void lumen_sched_init(void)
{
	struct sigaction sa;
	memset(&sa, 0, sizeof(sa));
	sa.sa_handler = SIG_IGN;
	sa.sa_flags = SA_NOCLDWAIT | SA_RESTART;
	sigemptyset(&sa.sa_mask);
	sigaction(SIGCHLD, &sa, NULL);   /* 自动回收子进程，避免僵尸 */

	sched_load_config();

	g_tasks[0].remaining = g_tasks[0].interval;
	g_tasks[1].remaining = SCHED_ACME_DELAY;

	g_sched_last = sched_mono_sec();
	g_sched_ready = true;

	lumen_log("INFO", "scheduler: started (ddns every %lds, acme every %lds, auto_renew=%s)",
		g_tasks[0].interval, g_tasks[1].interval, g_tasks[1].enabled ? "on" : "off");
}

void lumen_sched_reload(void)
{
	if (!g_sched_ready)
		return;
	sched_load_config();
	lumen_log("INFO", "scheduler: reloaded (ddns every %lds, auto_renew=%s)",
		g_tasks[0].interval, g_tasks[1].enabled ? "on" : "off");
}

void lumen_sched_tick(void)
{
	if (!g_sched_ready)
		return;

	long now = sched_mono_sec();
	long elapsed = now - g_sched_last;
	if (elapsed <= 0)
		return;
	g_sched_last = now;

	for (size_t i = 0; i < SCHED_TASK_COUNT; i++) {
		sched_task_t *t = &g_tasks[i];
		if (!t->enabled)
			continue;

		t->remaining -= elapsed;
		if (t->remaining > 0)
			continue;

		sched_spawn(t);
		t->remaining = t->interval;
	}
}

void lumen_sched_shutdown(void)
{
	g_sched_ready = false;
}
