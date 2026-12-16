/* SPDX-License-Identifier: MIT */
/*
 * sched.h - In-process periodic task scheduler
 *
 * 只调度「可以重复执行」的周期任务（DDNS 同步 / ACME 续期检查），
 * 到点后 fork + exec lumend 子命令，不占用主事件循环。
 */
#ifndef LUMEN_SCHED_H
#define LUMEN_SCHED_H

void lumen_sched_init(void);
void lumen_sched_reload(void);
void lumen_sched_tick(void);
void lumen_sched_shutdown(void);

#endif /* LUMEN_SCHED_H */
