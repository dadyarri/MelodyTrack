# Source from an interactive fish: retain these commands after the runner exits.
set -l script_directory (path dirname (status filename))
set -l runner (path resolve "$script_directory/dev_process.py")
set -l process_command $argv

function r --inherit-variable runner --inherit-variable process_command
    command python3 "$runner" $process_command
end

function к
    r
end

r
