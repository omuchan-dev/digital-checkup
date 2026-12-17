# peripherals.ps1 - present PnP devices of the "peripheral" classes + their signed driver info
# Read-only.
# facts.peripherals = { count, items:[ {name, class, manufacturer, status, driverProvider, driverVersion, driverDate} ] }
#   sorted by (class, name) with ordinal comparison (like Python). driver* are null when no driver record matched.
# Win32_PnPSignedDriver is slow (tens of seconds): that is why this collector runs in its own runspace.
param($Ctx)

$classes = @('USB', 'Bluetooth', 'HIDClass', 'Image', 'Media', 'Printer', 'Camera', 'AudioEndpoint', 'Net')
$devs = @(Get-PnpDevice -PresentOnly -ErrorAction Stop | Where-Object { $classes -contains $_.Class })

$drivers = @{}
try {
    $up = @($classes | ForEach-Object { $_.ToUpperInvariant() })
    foreach ($d in @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction Stop | Where-Object { $up -contains $_.DeviceClass })) {
        if ($d.DeviceID) {
            $dt = ''
            if ($d.DriverDate) { $dt = $d.DriverDate.ToString('yyyy-MM-dd') }
            $drivers[([string]$d.DeviceID).ToUpperInvariant()] = @{
                DeviceName = $d.DeviceName; Manufacturer = $d.Manufacturer; DriverProviderName = $d.DriverProviderName
                DriverVersion = $d.DriverVersion; DriverDate = $dt
            }
        }
    }
} catch { }     # driver info is optional: keep the device list

$sorted = New-Object 'System.Collections.Generic.SortedDictionary[string,object]' ([System.StringComparer]::Ordinal)
$seq = 0
foreach ($d in $devs) {
    $dr = $drivers[([string]$d.InstanceId).ToUpperInvariant()]
    if ($null -eq $dr) { $dr = @{} }
    $name = if ($d.FriendlyName) { [string]$d.FriendlyName } elseif ($dr.DeviceName) { [string]$dr.DeviceName } else { $null }
    $manu = if ($d.Manufacturer) { [string]$d.Manufacturer } elseif ($dr.Manufacturer) { [string]$dr.Manufacturer } else { $null }
    $date = if ($dr.DriverDate) { [string]$dr.DriverDate } else { $null }
    $row = [ordered]@{
        name = $name; class = $(if ($d.Class) { [string]$d.Class } else { $null }); manufacturer = $manu; status = $(if ($d.Status) { [string]$d.Status } else { $null })
        driverProvider = $(if ($dr.DriverProviderName) { [string]$dr.DriverProviderName } else { $null })
        driverVersion = $(if ($dr.DriverVersion) { [string]$dr.DriverVersion } else { $null })
        driverDate = $date
    }
    # key = (class, name) ordinal + sequence number (Python's sort is stable)
    $sorted[([string]$d.Class) + [string][char]0 + ([string]$name) + [string][char]0 + $seq.ToString('D6')] = $row
    $seq++
}
$ia = @($sorted.Values)

[ordered]@{ count = $ia.Count; items = $ia }
