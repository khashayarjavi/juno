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

my $juno = getppid();
my $held = $^O eq 'darwin' && $juno > 1 && !kill(0, $juno) && $! == 1 && getppid() == $juno;

my $bridge = fork();
die "no bridge: $!\n" unless defined $bridge;
if ($bridge == 0) {
    exec { $ARGV[0] } @ARGV or die "no bridge: $!\n";
}
# What JUNO sends goes to the bridge alone.
close STDIN;
1 while waitpid($bridge, 0) != $bridge && $!{EINTR};
my $code = $? & 127 ? 1 : $? >> 8;

# True once the system says three times running that it found none: one that was just starting another counts as one.
# One that has ended is still found until the system has taken note of it, so between two bursts this waits a moment.
sub swept {
    my @said;
    for my $burst (1 .. 5_000) {
        my $none = 0;
        for my $try (1 .. 20) {
            if (syscall(37, -1, 9, 0) == 0) { $none = 0; warn "found at burst $burst try $try\n" if $ENV{JUNO_SAY} && ($burst < 4 || $burst % 1000 == 0) && $try < 3; next; }
            warn "none: $!\n" if $ENV{JUNO_SAY};
            return 0 unless $!{ESRCH} || $!{EPERM};
            return 1 if ++$none == 3;
        }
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
