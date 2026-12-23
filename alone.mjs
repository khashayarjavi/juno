import { execFileSync } from "node:child_process";
import process from "node:process";
const script = `my $r=syscall(336,1,1,0,0,my $b="\\0"x400000,400000); print "list $r $!\\n"; my @a=unpack 'i*',substr $b,0,$r; my %c; for(@a){ next if $_==$$; my $g=defined getpgrp $_; my $k=kill(0,$_); my $e=$!+0; $c{$g?($k?'mine':"no$e"):'ended'}++; print "$_ " if $g&&$k;} print "$_=$c{$_} " for sort keys %c; print "last $a[-1] $a[-2]\\n";`;
const profile = `(version 1)(deny default)(allow process-exec*)(allow process-fork)(allow file-read*)(allow file-write*)(allow sysctl-read)(allow mach-lookup)(allow signal (target same-sandbox))(allow process-info* (target same-sandbox))`;
for (const extra of ["", "(allow process-info-listpids)"]) { try { process.stdout.write(`[${extra}] ` + execFileSync("/usr/bin/sandbox-exec", ["-p", profile + extra, "/usr/bin/perl", "-e", script], { encoding: "utf8" })); } catch (e) { console.log(String(e).slice(0, 600)); } }
