# Windows PowerShell, Outlook classique déjà ouvert. Pas de connexion, pas de création d'objet Outlook.
param([ValidateSet("agenda","courrier")][string]$Source)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
$items = @()
try {
    $outlook = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
    $session = $outlook.GetNamespace('MAPI')
    if ($Source -eq "agenda") {
        $begin = [DateTime]::Today
        $until = $begin.AddDays(8)
        $folder = $session.GetDefaultFolder(9)
        $all = $folder.Items
        $all.Sort('[Start]')
        $all.IncludeRecurrences = $true
        $filter = "[Start] < '" + $until.ToString('g') + "' AND [End] > '" + $begin.ToString('g') + "'"
        $events = $all.Restrict($filter)
        $visit = $events.GetFirst()
        $count = 0
        while ($null -ne $visit -and $count -lt 100) {
            $count++
            if ($visit.Class -eq 26 -and $visit.MeetingStatus -ne 5) {
                $items += [PSCustomObject]@{title=[string]$visit.Subject; at=$visit.Start.ToUniversalTime().ToString('o'); allDay=[bool]$visit.AllDayEvent}
            }
            $visit = $events.GetNext()
        }
    } else {
        $folder = $session.GetDefaultFolder(6)
        $messages = $folder.Items
        $messages.Sort('[ReceivedTime]', $true)
        $visit = $messages.GetFirst()
        $count = 0
        while ($null -ne $visit -and $count -lt 100) {
            $count++
            if ($visit.Class -eq 43) {
                $items += [PSCustomObject]@{title=[string]$visit.Subject; at=$visit.ReceivedTime.ToUniversalTime().ToString('o'); from=[string]$visit.SenderName; unread=[bool]$visit.UnRead}
            }
            $visit = $messages.GetNext()
        }
    }
    [Console]::Write((ConvertTo-Json -InputObject $items -Depth 3 -Compress))
} catch {
    exit 2
}
