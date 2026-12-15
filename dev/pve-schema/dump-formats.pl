#!/usr/bin/perl
# Prints, as JSON, the parts of the VM settings Proxmox's published API schema names only by format (pve-qm-rng,
# pve-vm-cpu-conf, ...). Run as root on a Proxmox node; its output is the second input of build.mjs.
#   perl dump-formats.pl > formats.json
use strict;
use warnings;
use JSON;
use PVE::JSONSchema;
use PVE::QemuServer;
use PVE::QemuServer::CPUConfig;
use PVE::QemuServer::RNG;

my @wanted = qw(pve-qm-watchdog pve-qm-rng pve-qm-smbios1 pve-qemu-sev-fmt pve-qemu-tdx-fmt pve-vm-cpu-conf);

# Patterns are compiled Perl regexes: written out as their source text.
sub plain {
    my ($x) = @_;
    return "$x" if ref($x) eq 'Regexp';
    return { map { $_ => plain($x->{$_}) } keys %$x } if ref($x) eq 'HASH';
    return [ map { plain($_) } @$x ] if ref($x) eq 'ARRAY';
    return undef if ref($x) eq 'CODE';
    return $x;
}

my %out;
for my $name (@wanted) {
    my $f = PVE::JSONSchema::get_format($name);
    die "$name is not a property-string format\n" if ref($f) ne 'HASH';
    $out{$name} = plain($f);
}
my $version = `pveversion`;
chomp $version;
print JSON->new->canonical->pretty->encode({ source => $version, formats => \%out });
