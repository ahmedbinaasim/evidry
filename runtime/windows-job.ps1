# Windows. Runs one command inside a job object, so that when the command ends or this process
# is stopped, everything the command started is stopped too, wherever it hid. The job object is
# made from memory with PowerShell, which Windows signs; no file of Evidry's has to be trusted.
#
# Evidry gives the work in environment variables, which are removed before the command starts:
#   EVIDRY_JOB_FILE  the program to start (a full path)
#   EVIDRY_JOB_LINE  its arguments, already quoted
#   EVIDRY_JOB_EXIT  a file to write its exit code to
#   EVIDRY_JOB_ENV   the whole environment of the command, as JSON
# This process itself runs with the user's normal environment: with an empty home it would
# rebuild its module cache on every start, which takes seconds.
$ErrorActionPreference = 'Stop'
# No "preparing modules" messages in the test's error output.
$ProgressPreference = 'SilentlyContinue'

function Fail($code, $message) {
  [Console]::Error.WriteLine("evidry: $message")
  exit $code
}

# Windows may restrict PowerShell, which also stops it making a job object.
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
  Fail 126 'PowerShell is restricted on this machine, so the processes a test starts cannot be controlled.'
}
if ([IntPtr]::Size -ne 8) { Fail 126 'Running tests without a container needs 64-bit Windows.' }

$file = $env:EVIDRY_JOB_FILE
$line = $env:EVIDRY_JOB_LINE
$done = $env:EVIDRY_JOB_EXIT
$variables = $env:EVIDRY_JOB_ENV | ConvertFrom-Json
Remove-Item Env:EVIDRY_JOB_FILE, Env:EVIDRY_JOB_LINE, Env:EVIDRY_JOB_EXIT, Env:EVIDRY_JOB_ENV

$assembly = [System.Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly(
  (New-Object System.Reflection.AssemblyName('EvidryJob')), 'Run')
$type = $assembly.DefineDynamicModule('EvidryJob').DefineType('Native', 'Public')
function Import($name, $returns, $parameters) {
  $method = $type.DefinePInvokeMethod($name, 'kernel32.dll', 'Public,Static,PinvokeImpl', 'Standard',
    $returns, $parameters, 'Winapi', 'Unicode')
  # Without this, .NET treats the result as an error code and throws it away.
  $method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [System.Reflection.MethodImplAttributes]::PreserveSig)
}
Import 'CreateJobObjectW' ([IntPtr]) @([IntPtr], [string])
Import 'SetInformationJobObject' ([bool]) @([IntPtr], [int], [IntPtr], [uint32])
Import 'AssignProcessToJobObject' ([bool]) @([IntPtr], [IntPtr])
Import 'TerminateJobObject' ([bool]) @([IntPtr], [uint32])
Import 'GetCurrentProcess' ([IntPtr]) @()
$native = $type.CreateType()

$job = $native::CreateJobObjectW([IntPtr]::Zero, $null)
if ($job -eq [IntPtr]::Zero) { Fail 126 'Windows would not create a job object.' }

# JOBOBJECT_EXTENDED_LIMIT_INFORMATION is 144 bytes; LimitFlags is at byte 16. 0x2000 stops
# everything in the job when the last handle to it closes, which is when this process ends.
$size = 144
$limits = [Runtime.InteropServices.Marshal]::AllocHGlobal($size)
for ($i = 0; $i -lt $size; $i++) { [Runtime.InteropServices.Marshal]::WriteByte($limits, $i, 0) }
[Runtime.InteropServices.Marshal]::WriteInt32($limits, 16, 0x2000)
if (-not $native::SetInformationJobObject($job, 9, $limits, $size)) { Fail 126 'Windows would not set up the job object.' }

# This process goes in first, so that nothing the command starts can be outside the job.
if (-not $native::AssignProcessToJobObject($job, $native::GetCurrentProcess())) {
  Fail 126 'Windows would not put the test run in a job object.'
}

$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $file
$info.Arguments = $line
$info.UseShellExecute = $false
# Exactly the given environment, nothing of this process's own.
$info.EnvironmentVariables.Clear()
foreach ($variable in $variables.PSObject.Properties) { $info.EnvironmentVariables[$variable.Name] = [string]$variable.Value }
$code = 127
try {
  $process = [System.Diagnostics.Process]::Start($info)
  $process.WaitForExit()
  $code = $process.ExitCode
} catch {
  [Console]::Error.WriteLine("evidry: $($_.Exception.Message)")
}
[IO.File]::WriteAllText($done, [string]$code)
# Ends this process as well, and everything else in the job.
$null = $native::TerminateJobObject($job, 0)
