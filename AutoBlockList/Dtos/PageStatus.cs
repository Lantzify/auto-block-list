using System.Runtime.Serialization;

namespace AutoBlockList.Dtos
{
    internal class PageStatus
    {
        [DataMember]
        public int Id { get; set; }

        [DataMember]
        public string? Name { get; set; }

        [DataMember]
        public Guid ContentTypeKey { get; set; }

        [DataMember]
        public bool Published { get; set; }

        [DataMember]
        public bool Converted { get; set; }
    }
}
