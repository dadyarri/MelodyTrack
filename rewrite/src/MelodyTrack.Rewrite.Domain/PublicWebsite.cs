using System.Collections.Immutable;

namespace MelodyTrack.Rewrite.Domain;

public sealed record SchoolPublicContent
{
    internal SchoolPublicContent(string name, string description, string callNumber, ExternalLink messenger)
    { Name = name; Description = description; CallNumber = callNumber; Messenger = messenger; }

    public string Name { get; }

    public string Description { get; }

    public string CallNumber { get; }

    public ExternalLink Messenger { get; }
}

public sealed record TeacherPublicProfile
{
    internal TeacherPublicProfile(StaffId staffId, string name, ExternalLink? photo, string description, string experience,
        ImmutableArray<string> directions)
    { StaffId = staffId; Name = name; Photo = photo; Description = description; Experience = experience; Directions = directions; }

    public StaffId StaffId { get; }

    public string Name { get; }

    public ExternalLink? Photo { get; }

    public string Description { get; }

    public string Experience { get; }

    public ImmutableArray<string> Directions { get; }
}

public sealed record PublicService(ServiceId Id, string Name, LessonDuration Duration, decimal Price)
{

}

public sealed record CalendarEvent(AppointmentId AppointmentId, TimeInterval Period, string ServiceName, string TeacherName,
    string? RoomName, string? ClientName)
{

}
