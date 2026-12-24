# The first program of a macOS sandbox (DECISIONS.md D-704): it starts the bridge (../box/bridge.mjs), and once the bridge
# has ended it ends every other program of the sandbox, then says so. macOS promises neither: a program that left its
# parent and its group goes on.
#
# It is Perl, a part of every macOS, for one thing Node.js cannot ask: a signal to "every process" but the one that
# sends it (the last word of the call, 0). From Node.js the signal ends its sender too, and nobody is left to say it.
#
# The profile lets a program signal those of its own sandbox only, so "every process" is exactly them. Without a sandbox
# it would be every program of the person: so it is asked first, while JUNO lives, whether JUNO itself is out of reach.
# Where that is not certain nothing is ended, and nothing is said.
use strict;
use warnings;
use POSIX ();

my $juno = getppid();
my $held = $^O eq 'darwin' && $juno > 1 && !kill(0, $juno) && $! == 1 && getppid() == $juno;

# A session of its own: no terminal of the person's, and no program of JUNO's in its group, which the profile's rules on
# other programs would let it read (DECISIONS.md D-711).
POSIX::setsid() > 0 or die "no session: $!\n";

my $bridge = fork();
die "no bridge: $!\n" unless defined $bridge;
if ($bridge == 0) {
    exec { $ARGV[0] } @ARGV or die "no bridge: $!\n";
}
# JUNO's second word: a bridge that does not end by itself is ended. This program goes on, for what is left to end.
$SIG{TERM} = sub { kill 'KILL', $bridge if $bridge; };
# What JUNO sends goes to the bridge alone.
close STDIN;
1 while waitpid($bridge, 0) != $bridge && $!{EINTR};
my $status = $?;
$bridge = 0;
my $code = $status & 127 ? 1 : $status >> 8;

# True once no program of the sandbox is left but this one. The answer to the signal cannot say it: macOS counts every
# ended program that nobody has taken note of yet, of the whole account. So the system is asked for all it runs at one
# moment (proc_listpids), and each of them is looked at after: when all of them still run and none can be signalled from
# here, none of them was the sandbox's, and only the sandbox could make another. One that went away in between may have
# left another behind, so it is asked again; one that had already ended before the list was made is no matter.
sub swept {
    my %ended;
    for my $burst (1 .. 5_000) {
        syscall(37, -1, 9, 0);
        my $room = "\0" x 400_000;
        my $long = syscall(336, 1, 1, 0, 0, $room, length $room);
        return 0 if $long <= 0;
        my @all = unpack 'i*', substr $room, 0, $long;
        # The list is newest first, and a short one ends early: only with the system's first program in it is it whole.
        my $clear = grep { $_ == 1 } @all;
        my %now;
        for my $pid (@all) {
            next if $pid <= 1 || $pid == $$;
            if (getpgrp($pid) < 0) { $now{$pid} = 1; $clear = 0 unless $ended{$pid}; }
            elsif (kill(0, $pid) || $! != 1) { $clear = 0; }
        }
        return 1 if $clear;
        %ended = %now;
        select undef, undef, undef, 0.001;
    }
    return 0;
}

if ($held && swept()) {
    # The bridge's own form (KIND.swept): no bytes, kind 9, no connection.
    my $said = pack 'VCV', 0, 9, 0;
    while (length $said) {
        my $wrote = syswrite STDOUT, $said;
        if (defined $wrote) { substr($said, 0, $wrote) = ''; }
        elsif ($!{EAGAIN} || $!{EINTR}) { select undef, undef, undef, 0.001; }
        else { last; }
    }
}
exit $code;
