//! Linux `NETLINK_NETFILTER` / ctnetlink socket transport.
//!
//! On non-Linux platforms the same public API exists and returns
//! [`crate::Error::UnsupportedPlatform`] without fabricating data, so the crate
//! and its parser/tracker tests build and run cleanly on macOS.

use std::time::Duration;

use crate::proto::{CtEntry, CtMessage};
use crate::{Error, Result};

pub const NETLINK_NETFILTER: i32 = 12;
pub const NFNLGRP_CONNTRACK_NEW: u32 = 1;
pub const NFNLGRP_CONNTRACK_UPDATE: u32 = 2;
pub const NFNLGRP_CONNTRACK_DESTROY: u32 = 3;
/// Netlink multicast group bitmask for NEW | UPDATE | DESTROY.
pub const NFNLGRP_CONNTRACK_ALL_MASK: u32 = (1 << (NFNLGRP_CONNTRACK_NEW - 1))
    | (1 << (NFNLGRP_CONNTRACK_UPDATE - 1))
    | (1 << (NFNLGRP_CONNTRACK_DESTROY - 1));

/// Result of one full conntrack dump request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DumpResult {
    pub messages: Vec<CtMessage>,
    pub entries: Vec<CtEntry>,
    /// True when netlink reported ENOBUFS or a truncated dump; caller should retry.
    pub enobufs: bool,
    /// True when NLM_F_DUMP_INTR was observed (interrupted dump); caller should retry.
    pub dump_intr: bool,
    /// True when NLMSG_DONE was observed.
    pub done: bool,
}

impl DumpResult {
    /// A dump is safe for `Tracker::apply_dump` only when it reached NLMSG_DONE
    /// without ENOBUFS/truncation or NLM_F_DUMP_INTR interruption.
    pub fn is_usable_for_apply(&self) -> bool {
        self.done && !self.enobufs && !self.dump_intr
    }
}

/// One non-blocking event receive batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventBatch {
    pub messages: Vec<CtMessage>,
    pub entries: Vec<CtEntry>,
    /// True when the socket reported an overrun / truncated datagram.
    pub enobufs: bool,
}

impl EventBatch {
    pub fn empty() -> Self {
        Self {
            messages: Vec::new(),
            entries: Vec::new(),
            enobufs: false,
        }
    }
}

pub fn open_netfilter_socket(groups: u32) -> Result<CtNetlinkClient> {
    CtNetlinkClient::open_groups(groups)
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::mem::{size_of, zeroed};
    use std::os::unix::io::RawFd;

    use crate::proto::{
        nlmsg_align, parse_netlink_messages, CtMessageKind, NFCT_MSG_GET, NLM_F_DUMP,
        NLM_F_DUMP_INTR, NLM_F_REQUEST,
    };

    #[derive(Debug)]
    pub struct CtNetlinkClient {
        fd: RawFd,
        seq: u32,
    }

    impl Drop for CtNetlinkClient {
        fn drop(&mut self) {
            if self.fd >= 0 {
                unsafe {
                    libc::close(self.fd);
                }
            }
        }
    }

    fn fd_error(context: &'static str) -> Error {
        let err = std::io::Error::last_os_error();
        let raw = err.raw_os_error().unwrap_or(0);
        if raw == libc::ENOBUFS {
            Error::Enobufs
        } else if raw == libc::EAGAIN || raw == libc::EWOULDBLOCK {
            Error::Timeout
        } else {
            Error::Io { context, code: raw }
        }
    }

    impl CtNetlinkClient {
        pub fn open_groups(groups: u32) -> Result<Self> {
            let fd = unsafe {
                libc::socket(
                    libc::AF_NETLINK,
                    libc::SOCK_RAW | libc::SOCK_CLOEXEC,
                    NETLINK_NETFILTER,
                )
            };
            if fd < 0 {
                return Err(fd_error("netlink socket"));
            }
            // Optional receive-buffer bump for large dumps; failure is non-fatal.
            let rcvbuf: libc::c_int = 1024 * 1024;
            unsafe {
                libc::setsockopt(
                    fd,
                    libc::SOL_SOCKET,
                    libc::SO_RCVBUF,
                    &rcvbuf as *const libc::c_int as *const libc::c_void,
                    size_of::<libc::c_int>() as libc::socklen_t,
                );
            }
            let mut addr: libc::sockaddr_nl = unsafe { zeroed() };
            addr.nl_family = libc::AF_NETLINK as libc::sa_family_t;
            addr.nl_pid = 0;
            addr.nl_groups = groups;
            let rc = unsafe {
                libc::bind(
                    fd,
                    &addr as *const libc::sockaddr_nl as *const libc::sockaddr,
                    size_of::<libc::sockaddr_nl>() as libc::socklen_t,
                )
            };
            if rc != 0 {
                let err = fd_error("netlink bind");
                unsafe {
                    libc::close(fd);
                }
                return Err(err);
            }
            Ok(Self { fd, seq: 0 })
        }

        pub fn set_receive_timeout(&self, timeout: Duration) -> Result<()> {
            if timeout.is_zero() {
                return Err(Error::InvalidMessage(
                    "receive timeout must be greater than zero",
                ));
            }
            let micros = timeout.as_micros();
            let secs = (micros / 1_000_000).min(i64::MAX as u128) as u64;
            let mut usec = (micros % 1_000_000) as u32;
            if secs == 0 && usec == 0 {
                // Non-zero sub-microsecond timeout must not truncate to {0,0} (infinite).
                usec = 1;
            }
            let tv = libc::timeval {
                tv_sec: secs as _,
                tv_usec: usec as _,
            };
            let rc = unsafe {
                libc::setsockopt(
                    self.fd,
                    libc::SOL_SOCKET,
                    libc::SO_RCVTIMEO,
                    &tv as *const libc::timeval as *const libc::c_void,
                    size_of::<libc::timeval>() as libc::socklen_t,
                )
            };
            if rc != 0 {
                return Err(fd_error("setsockopt SO_RCVTIMEO"));
            }
            Ok(())
        }

        fn send_dump_request(&mut self) -> Result<u32> {
            self.seq = self.seq.wrapping_add(1);
            if self.seq == 0 {
                self.seq = 1;
            }
            let seq = self.seq;
            // nlmsghdr (16) + nfgenmsg (4): AF_UNSPEC/version 0/res_id 0.
            let mut req = Vec::with_capacity(20);
            let msg_type = NFCT_MSG_GET;
            let flags = NLM_F_REQUEST | NLM_F_DUMP;
            req.extend_from_slice(&20u32.to_ne_bytes());
            req.extend_from_slice(&msg_type.to_ne_bytes());
            req.extend_from_slice(&flags.to_ne_bytes());
            req.extend_from_slice(&seq.to_ne_bytes());
            req.extend_from_slice(&0u32.to_ne_bytes());
            req.extend_from_slice(&[0u8, 0, 0, 0]);
            debug_assert_eq!(req.len(), 20);
            debug_assert_eq!(nlmsg_align(req.len()), 20);
            let mut kernel: libc::sockaddr_nl = unsafe { zeroed() };
            kernel.nl_family = libc::AF_NETLINK as libc::sa_family_t;
            kernel.nl_pid = 0;
            kernel.nl_groups = 0;
            let (sent, context): (isize, &'static str) = unsafe {
                (
                    libc::sendto(
                        self.fd,
                        req.as_ptr() as *const libc::c_void,
                        req.len(),
                        0,
                        &kernel as *const libc::sockaddr_nl as *const libc::sockaddr,
                        size_of::<libc::sockaddr_nl>() as libc::socklen_t,
                    ),
                    "netlink send dump request",
                )
            };
            if sent < 0 {
                return Err(fd_error(context));
            }
            if sent as usize != req.len() {
                return Err(Error::IoOther("short netlink dump send"));
            }
            Ok(seq)
        }

        fn drain_pending(&mut self) -> Result<()> {
            let mut buf = vec![0u8; 4096];
            for _ in 0..4096 {
                let mut iov = libc::iovec {
                    iov_base: buf.as_mut_ptr() as *mut libc::c_void,
                    iov_len: buf.len(),
                };
                let mut from: libc::sockaddr_nl = unsafe { zeroed() };
                let mut msg: libc::msghdr = unsafe { zeroed() };
                msg.msg_name = &mut from as *mut libc::sockaddr_nl as *mut libc::c_void;
                msg.msg_namelen = size_of::<libc::sockaddr_nl>() as libc::socklen_t;
                msg.msg_iov = &mut iov as *mut libc::iovec;
                msg.msg_iovlen = 1;
                let n = unsafe { libc::recvmsg(self.fd, &mut msg, libc::MSG_DONTWAIT) };
                if n < 0 {
                    let raw = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
                    if raw == libc::EAGAIN || raw == libc::EWOULDBLOCK {
                        return Ok(());
                    }
                    if raw == libc::EINTR || raw == libc::ENOBUFS {
                        continue;
                    }
                    return Err(Error::Io {
                        context: "drain interrupted netlink dump",
                        code: raw,
                    });
                }
                if n == 0 {
                    return Ok(());
                }
            }
            Err(Error::Enobufs)
        }

        /// Send a full NFCT_MSG_GET dump and parse all responses until NLMSG_DONE.
        /// ENOBUFS / MSG_TRUNC sets `DumpResult::enobufs = true` so callers can retry.
        pub fn dump_conntrack(&mut self) -> Result<DumpResult> {
            let seq = self.send_dump_request()?;
            let mut recv_buf = vec![0u8; 64 * 1024];
            let mut messages = Vec::new();
            let mut entries = Vec::new();
            let mut enobufs = false;
            let mut dump_intr = false;
            let mut done = false;
            let mut iterations = 0usize;

            loop {
                iterations += 1;
                if iterations > 65_536 {
                    return Err(Error::InvalidMessage(
                        "netlink dump exceeded iteration safety limit before NLMSG_DONE",
                    ));
                }
                let mut iov = libc::iovec {
                    iov_base: recv_buf.as_mut_ptr() as *mut libc::c_void,
                    iov_len: recv_buf.len(),
                };
                let mut from: libc::sockaddr_nl = unsafe { zeroed() };
                let mut msg: libc::msghdr = unsafe { zeroed() };
                msg.msg_name = &mut from as *mut libc::sockaddr_nl as *mut libc::c_void;
                msg.msg_namelen = size_of::<libc::sockaddr_nl>() as libc::socklen_t;
                msg.msg_iov = &mut iov as *mut libc::iovec;
                msg.msg_iovlen = 1;
                let n = unsafe { libc::recvmsg(self.fd, &mut msg, 0) };
                if n < 0 {
                    let err = std::io::Error::last_os_error();
                    let raw = err.raw_os_error().unwrap_or(0);
                    if raw == libc::ENOBUFS {
                        // Drain remaining dump skbs before returning flagged result.
                        self.drain_pending()?;
                        enobufs = true;
                        break;
                    }
                    if raw == libc::EINTR {
                        continue;
                    }
                    if raw == libc::EAGAIN || raw == libc::EWOULDBLOCK {
                        return Err(Error::Timeout);
                    }
                    return Err(Error::Io {
                        context: "netlink dump recvmsg",
                        code: raw,
                    });
                }
                if n == 0 {
                    return Err(Error::InvalidMessage(
                        "netlink dump recvmsg returned 0 before NLMSG_DONE",
                    ));
                }
                if from.nl_pid != 0 {
                    return Err(Error::InvalidMessage(
                        "netlink dump source sockaddr nl_pid is not kernel 0",
                    ));
                }
                if (msg.msg_flags & libc::MSG_TRUNC) != 0 {
                    self.drain_pending()?;
                    enobufs = true;
                    break;
                }
                let parsed = parse_netlink_messages(&recv_buf[..n as usize])?;
                'parsed: for parsed_msg in parsed {
                    if parsed_msg.header.seq != seq {
                        return Err(Error::InvalidMessage(
                            "netlink dump response sequence mismatch",
                        ));
                    }
                    if parsed_msg.header.flags & NLM_F_DUMP_INTR != 0 {
                        dump_intr = true;
                    }
                    match parsed_msg.kind {
                        CtMessageKind::Done => {
                            done = true;
                        }
                        CtMessageKind::Error(code) => {
                            if code == -libc::ENOBUFS {
                                self.drain_pending()?;
                                enobufs = true;
                                messages.push(parsed_msg);
                                // Drop any trailing entries in this datagram after ENOBUFS.
                                break 'parsed;
                            } else if code == -libc::EINTR {
                                dump_intr = true;
                            } else if code != 0 {
                                return Err(Error::Netlink(code));
                            }
                        }
                        CtMessageKind::New
                        | CtMessageKind::Update
                        | CtMessageKind::Destroy => {
                            if let Some(entry) = parsed_msg.entry.clone() {
                                entries.push(entry);
                            }
                        }
                        CtMessageKind::Other(_) => {}
                    }
                    messages.push(parsed_msg);
                }
                if done || enobufs {
                    break;
                }
            }
            if !done && !enobufs {
                if dump_intr {
                    return Ok(DumpResult {
                        messages,
                        entries,
                        enobufs: false,
                        dump_intr: true,
                        done: false,
                    });
                }
                return Err(Error::InvalidMessage(
                    "netlink dump ended without NLMSG_DONE",
                ));
            }
            Ok(DumpResult {
                messages,
                entries,
                enobufs,
                dump_intr,
                done,
            })
        }

        /// Non-blocking receive of one or more conntrack event datagrams.
        /// Caller-provided `buf` is resized only when smaller than 64 KiB and
        /// reused afterwards to minimize allocation churn.
        pub fn recv_event_batch_nonblocking(
            &mut self,
            buf: &mut Vec<u8>,
        ) -> Result<Option<EventBatch>> {
            const MIN_BUF: usize = 64 * 1024;
            if buf.len() < MIN_BUF {
                buf.resize(MIN_BUF, 0);
            }
            let mut iov = libc::iovec {
                iov_base: buf.as_mut_ptr() as *mut libc::c_void,
                iov_len: buf.len(),
            };
            let mut from: libc::sockaddr_nl = unsafe { zeroed() };
            let mut msg: libc::msghdr = unsafe { zeroed() };
            msg.msg_name = &mut from as *mut libc::sockaddr_nl as *mut libc::c_void;
            msg.msg_namelen = size_of::<libc::sockaddr_nl>() as libc::socklen_t;
            msg.msg_iov = &mut iov as *mut libc::iovec;
            msg.msg_iovlen = 1;
            let n = unsafe { libc::recvmsg(self.fd, &mut msg, libc::MSG_DONTWAIT) };
            if n < 0 {
                let err = std::io::Error::last_os_error();
                let raw = err.raw_os_error().unwrap_or(0);
                if raw == libc::EAGAIN || raw == libc::EWOULDBLOCK {
                    return Ok(None);
                }
                if raw == libc::ENOBUFS {
                    return Ok(Some(EventBatch {
                        messages: Vec::new(),
                        entries: Vec::new(),
                        enobufs: true,
                    }));
                }
                if raw == libc::EINTR {
                    return Ok(None);
                }
                return Err(Error::Io {
                    context: "netlink event recvmsg",
                    code: raw,
                });
            }
            if n == 0 {
                return Ok(None);
            }
            if from.nl_pid != 0 {
                return Err(Error::InvalidMessage(
                    "netlink event source sockaddr nl_pid is not kernel 0",
                ));
            }
            if (msg.msg_flags & libc::MSG_TRUNC) != 0 || n as usize > buf.len() {
                return Ok(Some(EventBatch {
                    messages: Vec::new(),
                    entries: Vec::new(),
                    enobufs: true,
                }));
            }
            let n = n as usize;
            let messages = parse_netlink_messages(&buf[..n])?;
            let mut entries = Vec::new();
            let mut enobufs = false;
            for msg in &messages {
                if let CtMessageKind::Error(code) = msg.kind {
                    if code == -libc::ENOBUFS {
                        enobufs = true;
                    }
                }
                if let Some(entry) = msg.entry.clone() {
                    entries.push(entry);
                }
            }
            Ok(Some(EventBatch {
                messages,
                entries,
                enobufs,
            }))
        }

        pub fn recv_nonblocking(&mut self, buf: &mut Vec<u8>) -> Result<Option<EventBatch>> {
            self.recv_event_batch_nonblocking(buf)
        }

        pub fn fd(&self) -> RawFd {
            self.fd
        }
    }

}

#[cfg(not(target_os = "linux"))]
mod platform {
    use super::*;

    /// Portable stub: never opens sockets or fabricates conntrack data off Linux.
    #[derive(Debug)]
    pub struct CtNetlinkClient {
        _private: (),
    }

    impl CtNetlinkClient {
        pub fn open_groups(_groups: u32) -> Result<Self> {
            Err(Error::UnsupportedPlatform)
        }

        pub fn set_receive_timeout(&self, _timeout: Duration) -> Result<()> {
            Err(Error::UnsupportedPlatform)
        }

        pub fn dump_conntrack(&mut self) -> Result<DumpResult> {
            Err(Error::UnsupportedPlatform)
        }

        pub fn recv_event_batch_nonblocking(
            &mut self,
            _buf: &mut Vec<u8>,
        ) -> Result<Option<EventBatch>> {
            Err(Error::UnsupportedPlatform)
        }

        pub fn recv_nonblocking(&mut self, _buf: &mut Vec<u8>) -> Result<Option<EventBatch>> {
            Err(Error::UnsupportedPlatform)
        }
    }
}

pub use platform::CtNetlinkClient;

impl CtNetlinkClient {
    /// Open a dump socket (unicast group 0) with a strict 2s default receive timeout.
    pub fn open_dump() -> Result<Self> {
        let client = Self::open_groups(0)?;
        client.set_receive_timeout(Duration::from_secs(2))?;
        Ok(client)
    }

    /// Open a multicast event listener for NFNLGRP_CONNTRACK_NEW | UPDATE | DESTROY.
    pub fn open_events(groups: u32) -> Result<Self> {
        Self::open_groups(groups)
    }

    /// Open the all-events listener (`NEW | UPDATE | DESTROY`).
    pub fn open_all_events() -> Result<Self> {
        Self::open_groups(NFNLGRP_CONNTRACK_ALL_MASK)
    }
}
